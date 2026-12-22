import Foundation
import Network

// MARK: - Native Network Connectivity Monitor (NWPathMonitor)

internal struct NativeNetworkStatus: Encodable {
  let isConnected: Bool
  let isWifi: Bool
  let isCellular: Bool
  let isExpensive: Bool

  func toDictionary() -> [String: Any] {
    return [
      "isConnected": isConnected,
      "isWifi": isWifi,
      "isCellular": isCellular,
      "isExpensive": isExpensive,
    ]
  }
}

internal final class NativeNetworkMonitor {
  private let monitor = NWPathMonitor()
  private let queue = DispatchQueue(label: "com.austin.anipocket.netmonitor")
  private let lock = NSLock()
  private var status = NativeNetworkStatus(
    isConnected: true,
    isWifi: true,
    isCellular: false,
    isExpensive: false
  )
  private var started = false
  var onChange: ((NativeNetworkStatus) -> Void)?

  func start() {
    lock.lock()
    if started {
      lock.unlock()
      return
    }
    started = true
    lock.unlock()

    monitor.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      let next = NativeNetworkStatus(
        isConnected: path.status == .satisfied,
        isWifi: path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet),
        isCellular: path.usesInterfaceType(.cellular),
        isExpensive: path.isExpensive
      )
      self.lock.lock()
      let changed =
        self.status.isConnected != next.isConnected ||
        self.status.isWifi != next.isWifi ||
        self.status.isCellular != next.isCellular ||
        self.status.isExpensive != next.isExpensive
      self.status = next
      let cb = self.onChange
      self.lock.unlock()

      if changed {
        cb?(next)
      }
    }
    monitor.start(queue: queue)
  }

  func stop() {
    lock.lock()
    let wasStarted = started
    started = false
    onChange = nil
    lock.unlock()
    if wasStarted {
      monitor.cancel()
    }
  }

  func currentStatus() -> NativeNetworkStatus {
    lock.lock()
    let s = status
    lock.unlock()
    return s
  }
}

// MARK: - Offline Download Models

internal struct StartOfflineDownloadInput: Decodable {
  let downloadId: String
  let url: String
  let contentType: String // "hls" | "progressive"
  let headers: [String: String]?
  let targetHeight: Int?
  let posterUrl: String?
  let previewUrl: String?
}

internal struct OfflineCompletionMarker: Codable {
  let downloadId: String
  let contentType: String
  let entryFile: String
  let totalBytes: Int64
  let localPosterFile: String?
  let localPreviewFile: String?
  let completedAtMs: Double
}

internal struct OfflineStorageStatsOut: Encodable {
  let totalBytes: Int64
  let downloadCount: Int
  let completedIds: [String]
}

// MARK: - Native Swift Offline Download Engine (Progressive MP4 + HLS/fMP4 Concurrent Downloader)

internal final class OfflineDownloadEngine: NSObject, URLSessionDownloadDelegate {
  private static let defaultUA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"

  private let stateQueue = DispatchQueue(label: "com.austin.anipocket.downloads.state")
  private let workQueue = DispatchQueue(label: "com.austin.anipocket.downloads.work", attributes: .concurrent)

  private var progressiveSession: URLSession!
  private let dataSession: URLSession

  private var activeJobs: [String: ActiveDownloadJob] = [:]
  private var progressiveTaskMap: [Int: String] = [:]
  private var resumeDataById: [String: Data] = [:]

  var onDownloadUpdate: (([String: Any]) -> Void)?

  private final class ActiveDownloadJob {
    let id: String
    let input: StartOfflineDownloadInput
    let directory: URL
    var isCancelled = false
    var isPaused = false
    var lastEmitTime: CFAbsoluteTime = 0
    var activeTasks: [URLSessionTask] = []
    weak var progressiveTask: URLSessionDownloadTask?
    var localPosterFile: String?
    var localPreviewFile: String?

    init(id: String, input: StartOfflineDownloadInput, directory: URL) {
      self.id = id
      self.input = input
      self.directory = directory
    }
  }

  override init() {
    let dataCfg = URLSessionConfiguration.default
    dataCfg.httpMaximumConnectionsPerHost = 8
    dataCfg.timeoutIntervalForRequest = 25
    dataCfg.timeoutIntervalForResource = 600
    dataCfg.waitsForConnectivity = true
    self.dataSession = URLSession(configuration: dataCfg)

    super.init()

    let dlCfg = URLSessionConfiguration.default
    dlCfg.httpMaximumConnectionsPerHost = 4
    dlCfg.timeoutIntervalForRequest = 30
    dlCfg.timeoutIntervalForResource = 1800
    dlCfg.waitsForConnectivity = true
    self.progressiveSession = URLSession(configuration: dlCfg, delegate: self, delegateQueue: nil)

    ensureBaseDirectory()
  }

  // MARK: - Directory Management

  func baseDirectoryURL() -> URL {
    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    return appSupport.appendingPathComponent("AniPocketDownloads", isDirectory: true)
  }

  func sanitizeId(_ raw: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    let filtered = raw.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }
    let str = String(filtered)
    return str.isEmpty ? "dl_unknown" : str
  }

  func directoryFor(downloadId: String) -> URL {
    return baseDirectoryURL().appendingPathComponent(sanitizeId(downloadId), isDirectory: true)
  }

  func fileURLForLocalServe(downloadId: String, fileName: String) -> URL? {
    // Prevent path traversal
    if downloadId.isEmpty || fileName.isEmpty ||
       downloadId.contains("..") || downloadId.contains("/") ||
       fileName.contains("..") || fileName.contains("/") || fileName.contains("\\") {
      return nil
    }
    let url = directoryFor(downloadId: downloadId).appendingPathComponent(fileName)
    return FileManager.default.fileExists(atPath: url.path) ? url : nil
  }

  private func ensureBaseDirectory() {
    let base = baseDirectoryURL()
    try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    var resourceValues = URLResourceValues()
    resourceValues.isExcludedFromBackup = true
    var mutableBase = base
    try? mutableBase.setResourceValues(resourceValues)
  }

  // MARK: - Public Control API

  func startDownload(input: StartOfflineDownloadInput) {
    let safeId = sanitizeId(input.downloadId)
    ensureBaseDirectory()
    let dir = directoryFor(downloadId: safeId)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

    stateQueue.async { [weak self] in
      guard let self else { return }
      // Cancel any existing job with the same ID before restarting
      if let prev = self.activeJobs[safeId] {
        prev.isCancelled = true
        prev.progressiveTask?.cancel()
        for t in prev.activeTasks { t.cancel() }
        self.activeJobs.removeValue(forKey: safeId)
      }

      // Check if already completed on disk
      let markerUrl = dir.appendingPathComponent("complete.json")
      if let markerData = try? Data(contentsOf: markerUrl),
         let marker = try? JSONDecoder().decode(OfflineCompletionMarker.self, from: markerData) {
        let entryUrl = dir.appendingPathComponent(marker.entryFile)
        if FileManager.default.fileExists(atPath: entryUrl.path) {
          self.emitCompleted(downloadId: input.downloadId, dir: dir, marker: marker)
          return
        }
      }

      let job = ActiveDownloadJob(id: safeId, input: input, directory: dir)
      self.activeJobs[safeId] = job

      self.emitEvent([
        "downloadId": input.downloadId,
        "status": "downloading",
        "progress": 0.0,
        "bytesDownloaded": 0,
        "totalBytes": 0,
        "contentType": input.contentType,
      ])

      // Cache poster & preview artwork in parallel (non-blocking)
      self.downloadArtworkInBackground(job: job)

      let isHls =
        input.contentType.lowercased() == "hls" ||
        input.url.lowercased().contains(".m3u8")

      if isHls {
        self.workQueue.async {
          self.runHlsDownload(job: job)
        }
      } else {
        self.startProgressiveDownload(job: job)
      }
    }
  }

  func pauseDownload(downloadId: String) {
    let safeId = sanitizeId(downloadId)
    stateQueue.async { [weak self] in
      guard let self, let job = self.activeJobs[safeId] else { return }
      job.isPaused = true

      if let progTask = job.progressiveTask {
        progTask.cancel { [weak self] resumeData in
          guard let self else { return }
          if let resumeData {
            self.stateQueue.async {
              self.resumeDataById[safeId] = resumeData
            }
          }
        }
      }
      for task in job.activeTasks {
        task.cancel()
      }
      job.activeTasks.removeAll()
      self.activeJobs.removeValue(forKey: safeId)

      let existingBytes = self.directoryByteSize(job.directory)
      self.emitEvent([
        "downloadId": job.input.downloadId,
        "status": "paused",
        "bytesDownloaded": existingBytes,
        "contentType": job.input.contentType,
      ])
    }
  }

  func cancelDownload(downloadId: String) {
    let safeId = sanitizeId(downloadId)
    stateQueue.async { [weak self] in
      guard let self else { return }
      let originalId = self.activeJobs[safeId]?.input.downloadId ?? downloadId
      if let job = self.activeJobs.removeValue(forKey: safeId) {
        job.isCancelled = true
        job.progressiveTask?.cancel()
        for task in job.activeTasks { task.cancel() }
        job.activeTasks.removeAll()
      }
      self.resumeDataById.removeValue(forKey: safeId)
      try? FileManager.default.removeItem(at: self.directoryFor(downloadId: safeId))

      self.emitEvent([
        "downloadId": originalId,
        "status": "cancelled",
        "progress": 0.0,
        "bytesDownloaded": 0,
        "totalBytes": 0,
      ])
    }
  }

  func deleteDownload(downloadId: String) {
    let safeId = sanitizeId(downloadId)
    stateQueue.async { [weak self] in
      guard let self else { return }
      if let job = self.activeJobs.removeValue(forKey: safeId) {
        job.isCancelled = true
        job.progressiveTask?.cancel()
        for task in job.activeTasks { task.cancel() }
      }
      self.resumeDataById.removeValue(forKey: safeId)
      try? FileManager.default.removeItem(at: self.directoryFor(downloadId: safeId))
    }
  }

  func deleteAllDownloads() {
    stateQueue.async { [weak self] in
      guard let self else { return }
      for (_, job) in self.activeJobs {
        job.isCancelled = true
        job.progressiveTask?.cancel()
        for task in job.activeTasks { task.cancel() }
      }
      self.activeJobs.removeAll()
      self.progressiveTaskMap.removeAll()
      self.resumeDataById.removeAll()
      let base = self.baseDirectoryURL()
      if let children = try? FileManager.default.contentsOfDirectory(at: base, includingPropertiesForKeys: nil) {
        for url in children {
          try? FileManager.default.removeItem(at: url)
        }
      }
    }
  }

  func getStorageStats() -> OfflineStorageStatsOut {
    let base = baseDirectoryURL()
    guard let folders = try? FileManager.default.contentsOfDirectory(
      at: base,
      includingPropertiesForKeys: [.isDirectoryKey],
      options: [.skipsHiddenFiles]
    ) else {
      return OfflineStorageStatsOut(totalBytes: 0, downloadCount: 0, completedIds: [])
    }

    var total: Int64 = 0
    var completedIds: [String] = []
    for folder in folders {
      total += directoryByteSize(folder)
      let markerUrl = folder.appendingPathComponent("complete.json")
      if let data = try? Data(contentsOf: markerUrl),
         let marker = try? JSONDecoder().decode(OfflineCompletionMarker.self, from: data) {
        let entryUrl = folder.appendingPathComponent(marker.entryFile)
        if FileManager.default.fileExists(atPath: entryUrl.path) {
          completedIds.append(marker.downloadId)
        }
      }
    }
    return OfflineStorageStatsOut(
      totalBytes: total,
      downloadCount: completedIds.count,
      completedIds: completedIds
    )
  }

  func resolveCompletedLocalInfo(downloadId: String) -> [String: Any]? {
    let dir = directoryFor(downloadId: downloadId)
    let markerUrl = dir.appendingPathComponent("complete.json")
    guard let data = try? Data(contentsOf: markerUrl),
          let marker = try? JSONDecoder().decode(OfflineCompletionMarker.self, from: data)
    else {
      return nil
    }
    let entryUrl = dir.appendingPathComponent(marker.entryFile)
    guard FileManager.default.fileExists(atPath: entryUrl.path) else {
      return nil
    }
    var out: [String: Any] = [
      "downloadId": marker.downloadId,
      "contentType": marker.contentType,
      "entryFile": marker.entryFile,
      "totalBytes": marker.totalBytes,
      "localFileUri": entryUrl.absoluteString,
      "safeId": sanitizeId(downloadId),
    ]
    if let p = marker.localPosterFile {
      let pUrl = dir.appendingPathComponent(p)
      if FileManager.default.fileExists(atPath: pUrl.path) {
        out["localPosterUri"] = pUrl.absoluteString
      }
    }
    if let pr = marker.localPreviewFile {
      let prUrl = dir.appendingPathComponent(pr)
      if FileManager.default.fileExists(atPath: prUrl.path) {
        out["localPreviewUri"] = prUrl.absoluteString
      }
    }
    return out
  }

  // MARK: - Progressive MP4 Downloader

  private func startProgressiveDownload(job: ActiveDownloadJob) {
    guard let url = URL(string: job.input.url) else {
      failJob(job, message: "Некорректная ссылка на видео")
      return
    }

    let task: URLSessionDownloadTask
    if let resumeData = resumeDataById.removeValue(forKey: job.id) {
      task = progressiveSession.downloadTask(withResumeData: resumeData)
    } else {
      var req = URLRequest(url: url)
      applyHeaders(job.input.headers, to: &req)
      task = progressiveSession.downloadTask(with: req)
    }

    job.progressiveTask = task
    progressiveTaskMap[task.taskIdentifier] = job.id
    task.resume()
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64,
    totalBytesExpectedToWrite: Int64
  ) {
    stateQueue.async { [weak self] in
      guard let self,
            let jobId = self.progressiveTaskMap[downloadTask.taskIdentifier],
            let job = self.activeJobs[jobId],
            !job.isCancelled && !job.isPaused
      else { return }

      let now = CFAbsoluteTimeGetCurrent()
      if now - job.lastEmitTime < 0.22 { return }
      job.lastEmitTime = now

      let progress: Double = totalBytesExpectedToWrite > 0
        ? min(0.99, max(0.0, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)))
        : 0.0

      self.emitEvent([
        "downloadId": job.input.downloadId,
        "status": "downloading",
        "progress": progress,
        "bytesDownloaded": totalBytesWritten,
        "totalBytes": max(0, totalBytesExpectedToWrite),
        "contentType": "progressive",
      ])
    }
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {
    // Must move temp file synchronously before this delegate callback returns!
    var matchedJob: ActiveDownloadJob?
    stateQueue.sync {
      if let jobId = self.progressiveTaskMap[downloadTask.taskIdentifier] {
        matchedJob = self.activeJobs[jobId]
      }
    }

    guard let job = matchedJob, !job.isCancelled && !job.isPaused else {
      try? FileManager.default.removeItem(at: location)
      return
    }

    if let http = downloadTask.response as? HTTPURLResponse, http.statusCode >= 400 {
      try? FileManager.default.removeItem(at: location)
      stateQueue.async { [weak self] in
        self?.failJob(job, message: "Сервер вернул ошибку \(http.statusCode)")
      }
      return
    }

    let destUrl = job.directory.appendingPathComponent("video.mp4")
    do {
      if FileManager.default.fileExists(atPath: destUrl.path) {
        try FileManager.default.removeItem(at: destUrl)
      }
      try FileManager.default.moveItem(at: location, to: destUrl)
      let fileSize = fileByteSize(destUrl)
      if fileSize < 10_000 {
        try? FileManager.default.removeItem(at: destUrl)
        stateQueue.async { [weak self] in
          self?.failJob(job, message: "Скачан пустой видеофайл")
        }
        return
      }

      stateQueue.async { [weak self] in
        guard let self else { return }
        self.progressiveTaskMap.removeValue(forKey: downloadTask.taskIdentifier)
        self.activeJobs.removeValue(forKey: job.id)
        let marker = OfflineCompletionMarker(
          downloadId: job.input.downloadId,
          contentType: "progressive",
          entryFile: "video.mp4",
          totalBytes: self.directoryByteSize(job.directory),
          localPosterFile: job.localPosterFile,
          localPreviewFile: job.localPreviewFile,
          completedAtMs: Date().timeIntervalSince1970 * 1000
        )
        self.writeCompletionMarker(marker, in: job.directory)
        self.emitCompleted(downloadId: job.input.downloadId, dir: job.directory, marker: marker)
      }
    } catch {
      stateQueue.async { [weak self] in
        self?.failJob(job, message: error.localizedDescription)
      }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error else { return }
    stateQueue.async { [weak self] in
      guard let self,
            let jobId = self.progressiveTaskMap.removeValue(forKey: task.taskIdentifier),
            let job = self.activeJobs[jobId]
      else { return }
      if job.isCancelled || job.isPaused { return }
      if (error as NSError).code == NSURLErrorCancelled { return }
      self.failJob(job, message: error.localizedDescription)
    }
  }

  // MARK: - HLS (.m3u8 / fMP4 / Separate Audio) Concurrent Downloader

  private struct HlsDownloadUnit {
    let remoteUrl: URL
    let localFileName: String
  }

  private func runHlsDownload(job: ActiveDownloadJob) {
    guard let rootUrl = URL(string: job.input.url) else {
      stateQueue.async { self.failJob(job, message: "Некорректная HLS ссылка") }
      return
    }

    do {
      let rootText = try fetchTextSync(url: rootUrl, headers: job.input.headers, job: job)
      if job.isCancelled || job.isPaused { return }

      var videoPlaylistUrl = rootUrl
      var videoPlaylistText = rootText
      var audioPlaylistUrl: URL? = nil
      var audioPlaylistText: String? = nil
      var selectedBandwidth = 2_500_000
      var selectedResolution: String? = nil
      var selectedCodecs: String? = nil

      // If Master Playlist -> pick target quality variant + optional separate audio track (Aksor fMP4)
      if rootText.contains("#EXT-X-STREAM-INF") {
        let parsed = parseMasterPlaylist(
          text: rootText,
          baseUrl: rootUrl,
          targetHeight: job.input.targetHeight ?? 0
        )
        guard let bestVariant = parsed.selectedVariant else {
          throw NSError(domain: "AniPocketDownload", code: 2, userInfo: [NSLocalizedDescriptionKey: "Не найден видеопоток в HLS манифесте"])
        }
        videoPlaylistUrl = bestVariant.url
        selectedBandwidth = bestVariant.bandwidth
        selectedResolution = bestVariant.resolution
        selectedCodecs = bestVariant.codecs
        videoPlaylistText = try fetchTextSync(url: videoPlaylistUrl, headers: job.input.headers, job: job)
        if job.isCancelled || job.isPaused { return }

        if let audioUrl = parsed.selectedAudioUrl {
          audioPlaylistUrl = audioUrl
          audioPlaylistText = try? fetchTextSync(url: audioUrl, headers: job.input.headers, job: job)
          if job.isCancelled || job.isPaused { return }
        }
      }

      // Parse video media playlist & build download units
      let videoParsed = rewriteMediaPlaylist(
        text: videoPlaylistText,
        baseUrl: videoPlaylistUrl,
        prefix: "v"
      )
      guard !videoParsed.units.isEmpty else {
        throw NSError(domain: "AniPocketDownload", code: 3, userInfo: [NSLocalizedDescriptionKey: "HLS плейлист не содержит сегментов"])
      }

      var allUnits = videoParsed.units
      var audioRewritten: String? = nil
      if let aText = audioPlaylistText, let aUrl = audioPlaylistUrl {
        let audioParsed = rewriteMediaPlaylist(text: aText, baseUrl: aUrl, prefix: "a")
        if !audioParsed.units.isEmpty {
          allUnits.append(contentsOf: audioParsed.units)
          audioRewritten = audioParsed.rewrittenPlaylist
        }
      }

      // Download all units concurrently (6 parallel workers)
      let totalCount = allUnits.count
      let progressLock = NSLock()
      var completedCount = 0
      var downloadedBytes: Int64 = 0
      var firstError: Error? = nil

      let semaphore = DispatchSemaphore(value: 6)
      let group = DispatchGroup()

      for unit in allUnits {
        if job.isCancelled || job.isPaused { break }
        progressLock.lock()
        let hasErr = firstError != nil
        progressLock.unlock()
        if hasErr { break }

        semaphore.wait()
        group.enter()

        workQueue.async { [weak self] in
          defer {
            semaphore.signal()
            group.leave()
          }
          guard let self else { return }
          if job.isCancelled || job.isPaused { return }

          let destUrl = job.directory.appendingPathComponent(unit.localFileName)
          let existingSize = self.fileByteSize(destUrl)

          if existingSize > 0 {
            // Already downloaded from a previous paused attempt -> skip!
            progressLock.lock()
            completedCount += 1
            downloadedBytes += existingSize
            let done = completedCount
            let bytes = downloadedBytes
            progressLock.unlock()
            self.emitHlsProgress(job: job, completed: done, total: totalCount, bytes: bytes)
            return
          }

          // Retry up to 3 times per segment for flaky CDNs
          var lastSegErr: Error? = nil
          for attempt in 0..<3 {
            if job.isCancelled || job.isPaused { return }
            do {
              let data = try self.fetchDataSync(url: unit.remoteUrl, headers: job.input.headers, job: job)
              if job.isCancelled || job.isPaused { return }
              if data.isEmpty {
                throw NSError(domain: "AniPocketDownload", code: 4, userInfo: [NSLocalizedDescriptionKey: "Пустой сегмент"])
              }
              try FileManager.default.createDirectory(at: job.directory, withIntermediateDirectories: true)
              try data.write(to: destUrl)
              let written = Int64(data.count)
              progressLock.lock()
              completedCount += 1
              downloadedBytes += written
              let done = completedCount
              let bytes = downloadedBytes
              progressLock.unlock()
              self.emitHlsProgress(job: job, completed: done, total: totalCount, bytes: bytes)
              lastSegErr = nil
              break
            } catch {
              lastSegErr = error
              if attempt < 2 && !job.isCancelled && !job.isPaused {
                Thread.sleep(forTimeInterval: 0.4 * Double(attempt + 1))
              }
            }
          }

          if let segErr = lastSegErr, !job.isCancelled && !job.isPaused {
            progressLock.lock()
            if firstError == nil { firstError = segErr }
            progressLock.unlock()
          }
        }
      }

      group.wait()

      if job.isCancelled || job.isPaused { return }
      if let err = firstError {
        throw err
      }

      // Write rewritten local playlists
      let videoM3u8Url = job.directory.appendingPathComponent("video.m3u8")
      try videoParsed.rewrittenPlaylist.write(to: videoM3u8Url, atomically: true, encoding: .utf8)

      let entryFile: String
      if let aRewritten = audioRewritten {
        let audioM3u8Url = job.directory.appendingPathComponent("audio.m3u8")
        try aRewritten.write(to: audioM3u8Url, atomically: true, encoding: .utf8)

        var masterLines = [
          "#EXTM3U",
          "#EXT-X-VERSION:7",
          "#EXT-X-INDEPENDENT-SEGMENTS",
          "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"Русский\",DEFAULT=YES,AUTOSELECT=YES,URI=\"audio.m3u8\"",
        ]
        var streamInf = "#EXT-X-STREAM-INF:BANDWIDTH=\(max(selectedBandwidth, 500_000)),AUDIO=\"aud\""
        if let res = selectedResolution { streamInf += ",RESOLUTION=\(res)" }
        if let codecs = selectedCodecs { streamInf += ",CODECS=\"\(codecs)\"" }
        masterLines.append(streamInf)
        masterLines.append("video.m3u8")

        let masterUrl = job.directory.appendingPathComponent("master.m3u8")
        try masterLines.joined(separator: "\n").write(to: masterUrl, atomically: true, encoding: .utf8)
        entryFile = "master.m3u8"
      } else {
        entryFile = "video.m3u8"
      }

      stateQueue.async { [weak self] in
        guard let self else { return }
        if job.isCancelled || job.isPaused { return }
        self.activeJobs.removeValue(forKey: job.id)
        let totalSize = self.directoryByteSize(job.directory)
        let marker = OfflineCompletionMarker(
          downloadId: job.input.downloadId,
          contentType: "hls",
          entryFile: entryFile,
          totalBytes: totalSize,
          localPosterFile: job.localPosterFile,
          localPreviewFile: job.localPreviewFile,
          completedAtMs: Date().timeIntervalSince1970 * 1000
        )
        self.writeCompletionMarker(marker, in: job.directory)
        self.emitCompleted(downloadId: job.input.downloadId, dir: job.directory, marker: marker)
      }
    } catch {
      stateQueue.async { [weak self] in
        guard let self else { return }
        if job.isCancelled || job.isPaused { return }
        self.failJob(job, message: error.localizedDescription)
      }
    }
  }

  private func emitHlsProgress(job: ActiveDownloadJob, completed: Int, total: Int, bytes: Int64) {
    stateQueue.async { [weak self] in
      guard let self, !job.isCancelled && !job.isPaused else { return }
      let now = CFAbsoluteTimeGetCurrent()
      if completed < total && now - job.lastEmitTime < 0.22 { return }
      job.lastEmitTime = now

      let ratio = total > 0 ? min(0.99, Double(completed) / Double(total)) : 0.0
      let estTotal = completed > 0 ? Int64(Double(bytes) / max(0.01, Double(completed) / Double(total))) : 0

      self.emitEvent([
        "downloadId": job.input.downloadId,
        "status": "downloading",
        "progress": ratio,
        "bytesDownloaded": bytes,
        "totalBytes": estTotal,
        "completedSegments": completed,
        "totalSegments": total,
        "contentType": "hls",
      ])
    }
  }

  // MARK: - M3U8 Parsers & Rewriters

  private struct MasterVariant {
    let url: URL
    let bandwidth: Int
    let height: Int
    let resolution: String?
    let codecs: String?
    let audioGroupId: String?
  }

  private func parseMasterPlaylist(
    text: String,
    baseUrl: URL,
    targetHeight: Int
  ) -> (selectedVariant: MasterVariant?, selectedAudioUrl: URL?) {
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
    var audioByGroup: [String: URL] = [:]
    var defaultAudioUrl: URL? = nil
    var variants: [MasterVariant] = []

    var i = 0
    while i < lines.count {
      let line = lines[i].trimmingCharacters(in: .whitespaces)
      if line.hasPrefix("#EXT-X-MEDIA:") && line.contains("TYPE=AUDIO") {
        if let uriStr = extractAttr("URI", from: line),
           let resolved = URL(string: uriStr, relativeTo: baseUrl)?.absoluteURL {
          if let groupId = extractAttr("GROUP-ID", from: line) {
            if audioByGroup[groupId] == nil || line.contains("DEFAULT=YES") {
              audioByGroup[groupId] = resolved
            }
          }
          if defaultAudioUrl == nil || line.contains("DEFAULT=YES") {
            defaultAudioUrl = resolved
          }
        }
      } else if line.hasPrefix("#EXT-X-STREAM-INF:") {
        let bw = Int(extractBareAttr("BANDWIDTH", from: line) ?? "") ?? 0
        let res = extractBareAttr("RESOLUTION", from: line)
        var h = 0
        if let res, let xIdx = res.lowercased().firstIndex(of: "x") {
          h = Int(res[res.index(after: xIdx)...]) ?? 0
        }
        let codecs = extractAttr("CODECS", from: line)
        let audioGroup = extractAttr("AUDIO", from: line)

        // Find next non-empty, non-comment URI line
        var j = i + 1
        while j < lines.count {
          let nextLine = lines[j].trimmingCharacters(in: .whitespaces)
          if !nextLine.isEmpty && !nextLine.hasPrefix("#") {
            if let resolved = URL(string: nextLine, relativeTo: baseUrl)?.absoluteURL {
              variants.append(MasterVariant(
                url: resolved,
                bandwidth: bw,
                height: h,
                resolution: res,
                codecs: codecs,
                audioGroupId: audioGroup
              ))
            }
            i = j
            break
          }
          j += 1
        }
      }
      i += 1
    }

    guard !variants.isEmpty else { return (nil, nil) }

    let selected: MasterVariant
    if targetHeight > 0 {
      if let exact = variants.first(where: { $0.height == targetHeight }) {
        selected = exact
      } else {
        let notHigher = variants.filter { $0.height > 0 && $0.height <= targetHeight }
          .sorted { ($0.height, $0.bandwidth) > ($1.height, $1.bandwidth) }
        if let bestUnder = notHigher.first {
          selected = bestUnder
        } else {
          selected = variants.sorted { ($0.height, $0.bandwidth) < ($1.height, $1.bandwidth) }.first!
        }
      }
    } else {
      selected = variants.sorted { ($0.height, $0.bandwidth) > ($1.height, $1.bandwidth) }.first!
    }

    let audioUrl: URL?
    if let grp = selected.audioGroupId {
      audioUrl = audioByGroup[grp] ?? defaultAudioUrl
    } else {
      audioUrl = defaultAudioUrl
    }

    return (selected, audioUrl)
  }

  private func rewriteMediaPlaylist(
    text: String,
    baseUrl: URL,
    prefix: String
  ) -> (rewrittenPlaylist: String, units: [HlsDownloadUnit]) {
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
    var outLines: [String] = []
    var units: [HlsDownloadUnit] = []
    var urlToLocal: [String: String] = [:]
    var segIdx = 0
    var keyIdx = 0
    var mapIdx = 0

    for raw in lines {
      let line = raw.trimmingCharacters(in: .whitespaces)
      if line.isEmpty {
        continue
      }

      if line.hasPrefix("#EXT-X-MAP:") {
        if let uriStr = extractAttr("URI", from: line),
           let resolved = URL(string: uriStr, relativeTo: baseUrl)?.absoluteURL {
          let key = resolved.absoluteString
          let localName: String
          if let existing = urlToLocal[key] {
            localName = existing
          } else {
            let ext = safeFileExtension(from: resolved, fallback: "mp4")
            localName = "\(prefix)_init_\(mapIdx).\(ext)"
            mapIdx += 1
            urlToLocal[key] = localName
            units.append(HlsDownloadUnit(remoteUrl: resolved, localFileName: localName))
          }
          outLines.append(replaceQuotedUri(in: line, with: localName))
          continue
        }
      }

      if line.hasPrefix("#EXT-X-KEY:") {
        if let uriStr = extractAttr("URI", from: line),
           let resolved = URL(string: uriStr, relativeTo: baseUrl)?.absoluteURL {
          let key = resolved.absoluteString
          let localName: String
          if let existing = urlToLocal[key] {
            localName = existing
          } else {
            localName = "\(prefix)_key_\(keyIdx).key"
            keyIdx += 1
            urlToLocal[key] = localName
            units.append(HlsDownloadUnit(remoteUrl: resolved, localFileName: localName))
          }
          outLines.append(replaceQuotedUri(in: line, with: localName))
          continue
        }
      }

      if line.hasPrefix("#") {
        outLines.append(line)
        continue
      }

      // Segment URI line
      if let resolved = URL(string: line, relativeTo: baseUrl)?.absoluteURL {
        let key = resolved.absoluteString
        let localName: String
        if let existing = urlToLocal[key] {
          localName = existing
        } else {
          let ext = safeFileExtension(from: resolved, fallback: "ts")
          localName = String(format: "%@_%05d.%@", prefix, segIdx, ext)
          segIdx += 1
          urlToLocal[key] = localName
          units.append(HlsDownloadUnit(remoteUrl: resolved, localFileName: localName))
        }
        outLines.append(localName)
      }
    }

    return (outLines.joined(separator: "\n"), units)
  }

  private func extractAttr(_ name: String, from line: String) -> String? {
    let pattern = "\(name)=\"([^\"]+)\""
    guard let regex = try? NSRegularExpression(pattern: pattern),
          let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
          let r = Range(match.range(at: 1), in: line)
    else { return nil }
    return String(line[r])
  }

  private func extractBareAttr(_ name: String, from line: String) -> String? {
    let pattern = "\(name)=([^,\\s]+)"
    guard let regex = try? NSRegularExpression(pattern: pattern),
          let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
          let r = Range(match.range(at: 1), in: line)
    else { return nil }
    return String(line[r]).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
  }

  private func replaceQuotedUri(in line: String, with newUri: String) -> String {
    guard let regex = try? NSRegularExpression(pattern: "URI=\"[^\"]+\"") else { return line }
    let range = NSRange(line.startIndex..., in: line)
    return regex.stringByReplacingMatches(in: line, range: range, withTemplate: "URI=\"\(newUri)\"")
  }

  private func safeFileExtension(from url: URL, fallback: String) -> String {
    let ext = url.pathExtension.lowercased()
    switch ext {
    case "ts", "m4s", "mp4", "aac", "fmp4", "m4a", "cmfv", "cmfa":
      return ext
    default:
      return fallback
    }
  }

  // MARK: - Networking & Helpers

  private func applyHeaders(_ headers: [String: String]?, to request: inout URLRequest) {
    var hasUA = false
    if let headers {
      for (k, v) in headers {
        if k.lowercased() == "user-agent" { hasUA = true }
        request.setValue(v, forHTTPHeaderField: k)
      }
    }
    if !hasUA {
      request.setValue(Self.defaultUA, forHTTPHeaderField: "User-Agent")
    }
  }

  private func fetchTextSync(url: URL, headers: [String: String]?, job: ActiveDownloadJob) throws -> String {
    let data = try fetchDataSync(url: url, headers: headers, job: job)
    guard let str = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) else {
      throw NSError(domain: "AniPocketDownload", code: 5, userInfo: [NSLocalizedDescriptionKey: "Не удалось прочитать плейлист"])
    }
    return str
  }

  private func fetchDataSync(url: URL, headers: [String: String]?, job: ActiveDownloadJob) throws -> Data {
    var req = URLRequest(url: url, timeoutInterval: 25)
    applyHeaders(headers, to: &req)

    let sem = DispatchSemaphore(value: 0)
    var outData: Data?
    var outResp: URLResponse?
    var outErr: Error?

    let task = dataSession.dataTask(with: req) { data, resp, err in
      outData = data
      outResp = resp
      outErr = err
      sem.signal()
    }

    stateQueue.sync {
      if job.isCancelled || job.isPaused {
        task.cancel()
      } else {
        job.activeTasks.append(task)
      }
    }
    task.resume()
    sem.wait()

    stateQueue.async {
      job.activeTasks.removeAll { $0.taskIdentifier == task.taskIdentifier }
    }

    if let err = outErr { throw err }
    if let http = outResp as? HTTPURLResponse, http.statusCode >= 400 {
      throw NSError(
        domain: "AniPocketDownload",
        code: http.statusCode,
        userInfo: [NSLocalizedDescriptionKey: "Ошибка загрузки HTTP \(http.statusCode)"]
      )
    }
    return outData ?? Data()
  }

  private func downloadArtworkInBackground(job: ActiveDownloadJob) {
    if let posterStr = job.input.posterUrl, let posterUrl = URL(string: posterStr) {
      let dest = job.directory.appendingPathComponent("poster.jpg")
      if FileManager.default.fileExists(atPath: dest.path) {
        job.localPosterFile = "poster.jpg"
      } else {
        var req = URLRequest(url: posterUrl, timeoutInterval: 15)
        req.setValue(Self.defaultUA, forHTTPHeaderField: "User-Agent")
        dataSession.dataTask(with: req) { [weak self] data, _, _ in
          guard let data, data.count > 500 else { return }
          if (try? data.write(to: dest, options: .atomic)) != nil {
            self?.stateQueue.async {
              job.localPosterFile = "poster.jpg"
            }
          }
        }.resume()
      }
    }

    if let previewStr = job.input.previewUrl, let previewUrl = URL(string: previewStr) {
      let dest = job.directory.appendingPathComponent("preview.jpg")
      if FileManager.default.fileExists(atPath: dest.path) {
        job.localPreviewFile = "preview.jpg"
      } else {
        var req = URLRequest(url: previewUrl, timeoutInterval: 15)
        req.setValue(Self.defaultUA, forHTTPHeaderField: "User-Agent")
        dataSession.dataTask(with: req) { [weak self] data, _, _ in
          guard let data, data.count > 500 else { return }
          if (try? data.write(to: dest, options: .atomic)) != nil {
            self?.stateQueue.async {
              job.localPreviewFile = "preview.jpg"
            }
          }
        }.resume()
      }
    }
  }

  private func writeCompletionMarker(_ marker: OfflineCompletionMarker, in dir: URL) {
    if let encoded = try? JSONEncoder().encode(marker) {
      let url = dir.appendingPathComponent("complete.json")
      try? encoded.write(to: url, options: .atomic)
    }
  }

  private func emitCompleted(downloadId: String, dir: URL, marker: OfflineCompletionMarker) {
    let entryUrl = dir.appendingPathComponent(marker.entryFile)
    var payload: [String: Any] = [
      "downloadId": downloadId,
      "safeId": sanitizeId(downloadId),
      "status": "completed",
      "progress": 1.0,
      "bytesDownloaded": marker.totalBytes,
      "totalBytes": marker.totalBytes,
      "contentType": marker.contentType,
      "entryFile": marker.entryFile,
      "localFileUri": entryUrl.absoluteString,
    ]
    if let p = marker.localPosterFile {
      let pUrl = dir.appendingPathComponent(p)
      if FileManager.default.fileExists(atPath: pUrl.path) {
        payload["localPosterUri"] = pUrl.absoluteString
      }
    }
    if let pr = marker.localPreviewFile {
      let prUrl = dir.appendingPathComponent(pr)
      if FileManager.default.fileExists(atPath: prUrl.path) {
        payload["localPreviewUri"] = prUrl.absoluteString
      }
    }
    emitEvent(payload)
  }

  private func failJob(_ job: ActiveDownloadJob, message: String) {
    activeJobs.removeValue(forKey: job.id)
    emitEvent([
      "downloadId": job.input.downloadId,
      "status": "failed",
      "error": message,
      "contentType": job.input.contentType,
    ])
  }

  private func emitEvent(_ payload: [String: Any]) {
    onDownloadUpdate?(payload)
  }

  private func fileByteSize(_ url: URL) -> Int64 {
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
          let size = attrs[.size] as? NSNumber
    else { return 0 }
    return size.int64Value
  }

  private func directoryByteSize(_ dir: URL) -> Int64 {
    guard let enumerator = FileManager.default.enumerator(
      at: dir,
      includingPropertiesForKeys: [.fileSizeKey],
      options: [.skipsHiddenFiles]
    ) else { return 0 }
    var total: Int64 = 0
    for case let fileURL as URL in enumerator {
      if let vals = try? fileURL.resourceValues(forKeys: [.fileSizeKey]),
         let sz = vals.fileSize {
        total += Int64(sz)
      }
    }
    return total
  }
}
