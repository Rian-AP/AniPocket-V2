import ExpoModulesCore
import Foundation
import ImageIO
import Network
import UIKit

// MARK: - Native Swift Stream Resolvers (Kodik / CVH / Aksor / VK + HTTP/2 & HTTP/3 Preconnect)

private struct ResolveKodikInput: Decodable {
  let iframeUrl: String
}

private struct ResolveCvhInput: Decodable {
  let iframeUrl: String
  let dubbing: String?
  let episode: String?
  let season: String?
}

private struct ResolveAksorInput: Decodable {
  let iframeUrl: String
  let videoId: Int
  let preferredQuality: Int?
}

private struct ResolveAksorQualityInput: Decodable {
  let videoId: Int
  let label: String
  let mpdUrl: String
}

private struct ResolveVkInput: Decodable {
  let iframeUrl: String
}

private struct NativeSkipInterval: Encodable {
  let start: Double
  let end: Double
}

private struct NativeSkips: Encodable {
  let opening: NativeSkipInterval?
  let ending: NativeSkipInterval?
}

private struct NativeStreamQualityOut: Encodable {
  let label: String
  let height: Int
  let url: String
  let contentType: String
  let headers: [String: String]?
  let mpdUrl: String?

  init(label: String, height: Int, url: String, contentType: String, headers: [String: String]?, mpdUrl: String? = nil) {
    self.label = label
    self.height = height
    self.url = url
    self.contentType = contentType
    self.headers = headers
    self.mpdUrl = mpdUrl
  }
}

private struct ResolveAksorOutput: Encodable {
  let qualities: [NativeStreamQualityOut]
  let defaultQualityIndex: Int
  let skips: NativeSkips?
}

private struct ResolveVkOutput: Encodable {
  let qualities: [NativeStreamQualityOut]
  let previewImageUrl: String?
  let timelineThumbsRaw: String?
  let hlsUrl: String?
  let dmcaError: String?
  let softError: String?
}

private struct ResolveKodikOutput: Encodable {
  let qualities: [NativeStreamQualityOut]
  let previewImageUrl: String?
  let thumbnails: [String]?
}

private struct ResolveCvhOutput: Encodable {
  let qualities: [NativeStreamQualityOut]
  let previewImageUrl: String?
  let durationSec: Double?
  let hlsUrl: String?
}

private struct KodikSignSessionSwift: Codable {
  let origin: String
  var endpoint: String
  let d: String
  let d_sign: String
  let pd: String
  let pd_sign: String
  let ref: String
  let ref_sign: String
  let expiresAtMs: Double
}

private struct CvhPlaylistItemSwift {
  let vkId: String
  let voiceStudio: String
  let voiceType: String
  let episode: Int?
  let season: Int?
}

private final class NativeStreamResolverEngine {
  static let iosSafariUA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
  static let desktopChromeUA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  static let yummyOrigin = "https://ru.yummyani.me"
  static let yummyReferer = "https://ru.yummyani.me/"

  private let session: URLSession
  private let stateQueue = DispatchQueue(label: "com.austin.anipocket.resolver.state")
  private var lastPreconnectAt: [String: Date] = [:]

  // Kodik persisted ~24h domain signs
  private let kodikDefaultsKey = "anipocket_kodik_signs_swift_v1"
  private var kodikSignsByOrigin: [String: KodikSignSessionSwift] = [:]
  private var kodikEndpoint: String = "/ftor"
  private var kodikHydrated = false

  // CVH per-anime playlist cache & in-flight deduplication
  private var cvhPlaylistCache: [String: (items: [CvhPlaylistItemSwift], fetchedAt: Date)] = [:]
  private var cvhPlaylistInflight: [String: [(Result<[CvhPlaylistItemSwift], Error>) -> Void]] = [:]

  init() {
    let cfg = URLSessionConfiguration.ephemeral
    cfg.httpMaximumConnectionsPerHost = 12
    cfg.timeoutIntervalForRequest = 9
    cfg.timeoutIntervalForResource = 18
    cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
    cfg.httpShouldSetCookies = false
    cfg.waitsForConnectivity = false
    self.session = URLSession(configuration: cfg)
  }

  // MARK: - Zero-cache DNS + TCP + TLS 1.3 + HTTP/2/HTTP/3 Preconnect

  func preconnect(origins: [String]) {
    stateQueue.async { [weak self] in
      guard let self else { return }
      let now = Date()
      for raw in origins {
        let origin = self.extractOrigin(from: raw)
        guard !origin.isEmpty else { continue }
        if let prev = self.lastPreconnectAt[origin], now.timeIntervalSince(prev) < 40 {
          continue
        }
        self.lastPreconnectAt[origin] = now
        guard let url = URL(string: "\(origin)/") else { continue }
        var req = URLRequest(url: url, timeoutInterval: 3.0)
        req.httpMethod = "HEAD"
        req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
        self.session.dataTask(with: req) { _, _, _ in }.resume()
      }
    }
  }

  // MARK: - Common Helpers

  private func extractOrigin(from urlString: String, fallback: String = "") -> String {
    guard let comps = URLComponents(string: normalizeProtocol(urlString)),
          let scheme = comps.scheme, let host = comps.host
    else {
      return fallback
    }
    if let port = comps.port {
      return "\(scheme)://\(host):\(port)"
    }
    return "\(scheme)://\(host)"
  }

  private func normalizeProtocol(_ raw: String?) -> String {
    guard let raw else { return "" }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\\/", with: "/")
    if s.isEmpty { return "" }
    if s.hasPrefix("//") { return "https:\(s)" }
    return s
  }

  private func parseQueryParams(_ urlString: String) -> [String: String] {
    guard let comps = URLComponents(string: urlString), let items = comps.queryItems else {
      return [:]
    }
    var out: [String: String] = [:]
    for it in items {
      out[it.name] = it.value ?? ""
    }
    return out
  }

  private func formEncode(_ pairs: [(String, String)]) -> Data {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-._~")
    let body = pairs.map { k, v in
      let ek = k.addingPercentEncoding(withAllowedCharacters: allowed) ?? k
      let ev = v.addingPercentEncoding(withAllowedCharacters: allowed) ?? v
      return "\(ek)=\(ev)"
    }.joined(separator: "&")
    return Data(body.utf8)
  }

  private func firstRegexCapture(_ pattern: String, in text: String, options: NSRegularExpression.Options = []) -> String? {
    guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return nil }
    let range = NSRange(text.startIndex..., in: text)
    guard let m = re.firstMatch(in: text, range: range), m.numberOfRanges > 1,
          let r = Range(m.range(at: 1), in: text)
    else { return nil }
    return String(text[r])
  }

  private func normalizeStandardHeight(_ h: Int) -> Int {
    if h >= 2000 { return 2160 }
    if h >= 1350 { return 1440 }
    if h >= 1000 { return 1080 }
    if h >= 680 { return 720 }
    if h >= 440 { return 480 }
    if h >= 320 { return 360 }
    return h
  }

  private func formatQualityBadge(_ h: Int) -> String {
    if h >= 2160 { return "4K" }
    if h >= 1440 { return "2K" }
    if h > 0 { return "\(h)p" }
    return "Авто"
  }

  private func makeError(_ message: String) -> NSError {
    NSError(domain: "NativeStreamResolver", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
  }

  // MARK: - 2. Native Kodik Resolver

  private func hydrateKodikSignsLocked() {
    guard !kodikHydrated else { return }
    kodikHydrated = true
    guard let raw = UserDefaults.standard.string(forKey: kodikDefaultsKey),
          let data = raw.data(using: .utf8),
          let saved = try? JSONDecoder().decode(KodikSignSessionSwift.self, from: data)
    else { return }
    let nowMs = Date().timeIntervalSince1970 * 1000
    if saved.expiresAtMs > nowMs + 900_000 {
      kodikSignsByOrigin[saved.origin] = saved
      if saved.endpoint.hasPrefix("/") {
        kodikEndpoint = saved.endpoint
      }
    }
  }

  private func persistKodikSignLocked(_ s: KodikSignSessionSwift) {
    kodikSignsByOrigin[s.origin] = s
    if let data = try? JSONEncoder().encode(s), let str = String(data: data, encoding: .utf8) {
      UserDefaults.standard.set(str, forKey: kodikDefaultsKey)
    }
  }

  private func parseKodikSignExpiryMs(_ sign: String) -> Double {
    let fallback = (Date().timeIntervalSince1970 + 6 * 3600) * 1000
    guard let re = try? NSRegularExpression(pattern: ":(\\d{2})(\\d{2})(\\d{2})(\\d{2})(\\d{2})$"),
          let m = re.firstMatch(in: sign, range: NSRange(sign.startIndex..., in: sign)),
          m.numberOfRanges == 6
    else { return fallback }
    func num(_ idx: Int) -> Int {
      Range(m.range(at: idx), in: sign).flatMap { Int(sign[$0]) } ?? 0
    }
    var comps = DateComponents()
    comps.calendar = Calendar(identifier: .gregorian)
    comps.timeZone = TimeZone(secondsFromGMT: 0)
    comps.year = 2000 + num(1)
    comps.month = num(2)
    comps.day = num(3)
    comps.hour = num(4)
    comps.minute = num(5)
    if let date = comps.date, date.timeIntervalSince1970 > Date().timeIntervalSince1970 - 86400 {
      return date.timeIntervalSince1970 * 1000
    }
    return fallback
  }

  private func decodeKodikSrc(_ encoded: String) -> String? {
    if encoded.contains("m3u8") || encoded.hasPrefix("http") || encoded.hasPrefix("//") {
      return normalizeProtocol(encoded)
    }
    let shifts = [18] + (0..<26).filter { $0 != 18 }
    let scalars = Array(encoded.unicodeScalars)
    for shift in shifts {
      var rot = ""
      rot.reserveCapacity(scalars.count)
      for sc in scalars {
        let v = sc.value
        if v >= 97 && v <= 122 {
          rot.append(Character(UnicodeScalar(((v - 97 + UInt32(shift)) % 26) + 97)!))
        } else if v >= 65 && v <= 90 {
          rot.append(Character(UnicodeScalar(((v - 65 + UInt32(shift)) % 26) + 65)!))
        } else {
          rot.append(Character(sc))
        }
      }
      let cleaned = rot.filter {
        ($0 >= "A" && $0 <= "Z") || ($0 >= "a" && $0 <= "z") || ($0 >= "0" && $0 <= "9") || $0 == "+" || $0 == "/" || $0 == "="
      }
      let rem = cleaned.count % 4
      let padded = rem == 0 ? cleaned : cleaned + String(repeating: "=", count: 4 - rem)
      if let d = Data(base64Encoded: padded), let decoded = String(data: d, encoding: .utf8) {
        if decoded.contains(".m3u8") || decoded.contains(".mp4") {
          return normalizeProtocol(decoded)
        }
      }
    }
    return nil
  }

  private func parseKodikLinks(_ json: [String: Any], origin: String) -> [NativeStreamQualityOut] {
    guard let links = json["links"] as? [String: [[String: Any]]] else { return [] }
    let sortedKeys = links.keys.sorted { (Int($0) ?? 0) > (Int($1) ?? 0) }
    var out: [NativeStreamQualityOut] = []
    for k in sortedKeys {
      guard let first = links[k]?.first, let src = first["src"] as? String,
            let decoded = decodeKodikSrc(src)
      else { continue }
      let h = Int(k) ?? 0
      out.append(NativeStreamQualityOut(
        label: h > 0 ? "\(h)p" : "\(k)p",
        height: h,
        url: decoded,
        contentType: decoded.contains(".m3u8") ? "hls" : "progressive",
        headers: ["Referer": "\(origin)/", "User-Agent": Self.iosSafariUA]
      ))
    }
    return out
  }

  private func postKodikFtor(
    origin: String,
    endpoint: String,
    iframeUrl: String,
    sign: KodikSignSessionSwift,
    vType: String,
    vId: String,
    vHash: String,
    completion: @escaping (_ status: Int, _ json: [String: Any]?) -> Void
  ) {
    guard let url = URL(string: "\(origin)\(endpoint)") else {
      completion(0, nil)
      return
    }
    var req = URLRequest(url: url, timeoutInterval: 8.0)
    req.httpMethod = "POST"
    req.httpBody = formEncode([
      ("d", sign.d),
      ("d_sign", sign.d_sign),
      ("pd", sign.pd),
      ("pd_sign", sign.pd_sign),
      ("ref", sign.ref),
      ("ref_sign", sign.ref_sign),
      ("bad_user", "true"),
      ("cdn_is_working", "true"),
      ("type", vType),
      ("hash", vHash),
      ("id", vId),
    ])
    req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
    req.setValue("application/x-www-form-urlencoded; charset=UTF-8", forHTTPHeaderField: "Content-Type")
    req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
    req.setValue(origin, forHTTPHeaderField: "Origin")
    req.setValue(iframeUrl, forHTTPHeaderField: "Referer")
    req.setValue("application/json, text/javascript, */*; q=0.01", forHTTPHeaderField: "Accept")

    session.dataTask(with: req) { data, response, _ in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard status >= 200, status < 300, let data,
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else {
        completion(status, nil)
        return
      }
      completion(status, json)
    }.resume()
  }

  func resolveKodik(
    input: ResolveKodikInput,
    completion: @escaping (Result<ResolveKodikOutput, Error>) -> Void
  ) {
    let iframeUrl = normalizeProtocol(input.iframeUrl)
    let origin = extractOrigin(from: iframeUrl, fallback: "https://kodikplayer.com")

    func runBootstrap() {
      guard let url = URL(string: iframeUrl) else {
        completion(.failure(self.makeError("Kodik: некорректный URL")))
        return
      }
      var req = URLRequest(url: url, timeoutInterval: 9.0)
      req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
      req.setValue(Self.yummyReferer, forHTTPHeaderField: "Referer")

      self.session.dataTask(with: req) { [weak self] data, response, error in
        guard let self else { return }
        if let error {
          completion(.failure(error))
          return
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status >= 200, status < 300, let data, let html = String(data: data, encoding: .utf8) else {
          completion(.failure(self.makeError("Kodik недоступен (HTTP \(status))")))
          return
        }

        // Parse thumbnails
        var thumbs: [String] = []
        if let thumbArrStr = self.firstRegexCapture("thumbnails\\s*=\\s*(\\[[^\\]]+\\])", in: html),
           let td = thumbArrStr.data(using: .utf8),
           let arr = try? JSONSerialization.jsonObject(with: td) as? [String]
        {
          thumbs = arr.map { self.normalizeProtocol($0) }.filter { !$0.isEmpty }
        }
        let preview = thumbs.isEmpty ? nil : thumbs[min(2, thumbs.count / 2)]

        guard let upStr = self.firstRegexCapture("urlParams\\s*=\\s*'([^']+)'", in: html),
              let upData = upStr.data(using: .utf8),
              let up = try? JSONSerialization.jsonObject(with: upData) as? [String: Any],
              let vType = self.firstRegexCapture("vInfo\\.type\\s*=\\s*['\"]([^'\"]+)['\"]", in: html)
                ?? self.firstRegexCapture("var\\s+type\\s*=\\s*['\"]([^'\"]+)['\"]", in: html),
              let vHash = self.firstRegexCapture("vInfo\\.hash\\s*=\\s*['\"]([^'\"]+)['\"]", in: html),
              let vId = self.firstRegexCapture("vInfo\\.id\\s*=\\s*['\"]([^'\"]+)['\"]", in: html)
        else {
          completion(.failure(self.makeError("Kodik: не удалось прочитать параметры плеера")))
          return
        }

        let d = (up["d"] as? String) ?? "ru.yummyani.me"
        let dSign = (up["d_sign"] as? String) ?? ""
        let pd = (up["pd"] as? String) ?? "kodikplayer.com"
        let pdSign = (up["pd_sign"] as? String) ?? ""
        let rawRef = (up["ref"] as? String) ?? ""
        let decodedRef = rawRef.removingPercentEncoding ?? rawRef
        let refSign = (up["ref_sign"] as? String) ?? ""

        let ep = self.stateQueue.sync { self.kodikEndpoint }
        let expMs = min(
          self.parseKodikSignExpiryMs(dSign),
          self.parseKodikSignExpiryMs(pdSign),
          self.parseKodikSignExpiryMs(refSign)
        )
        var sign = KodikSignSessionSwift(
          origin: origin, endpoint: ep, d: d, d_sign: dSign,
          pd: pd, pd_sign: pdSign, ref: decodedRef, ref_sign: refSign, expiresAtMs: expMs
        )
        self.stateQueue.async { self.persistKodikSignLocked(sign) }

        self.postKodikFtor(origin: origin, endpoint: ep, iframeUrl: iframeUrl, sign: sign, vType: vType, vId: vId, vHash: vHash) { fStatus, json in
          if let json {
            let qs = self.parseKodikLinks(json, origin: origin)
            if !qs.isEmpty {
              completion(.success(ResolveKodikOutput(qualities: qs, previewImageUrl: preview, thumbnails: thumbs.isEmpty ? nil : thumbs)))
              return
            }
          }
          if fStatus == 404,
             let pjsPath = self.firstRegexCapture("(/assets/js/app\\.player_single\\.[^'\"]+)", in: html),
             let jsUrl = URL(string: "\(origin)\(pjsPath)")
          {
            var jsReq = URLRequest(url: jsUrl, timeoutInterval: 7.0)
            jsReq.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
            jsReq.setValue("\(origin)/", forHTTPHeaderField: "Referer")
            self.session.dataTask(with: jsReq) { jsData, _, _ in
              if let jsData, let jsText = String(data: jsData, encoding: .utf8),
                 let b64 = self.firstRegexCapture("type:\\s*\"POST\",\\s*url:\\s*atob\\(\"([^\"]+)\"\\)", in: jsText),
                 let d = Data(base64Encoded: b64),
                 let newEp = String(data: d, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
                 newEp.hasPrefix("/")
              {
                sign.endpoint = newEp
                self.stateQueue.async {
                  self.kodikEndpoint = newEp
                  self.persistKodikSignLocked(sign)
                }
                self.postKodikFtor(origin: origin, endpoint: newEp, iframeUrl: iframeUrl, sign: sign, vType: vType, vId: vId, vHash: vHash) { s2, json2 in
                  if let json2 {
                    let qs2 = self.parseKodikLinks(json2, origin: origin)
                    if !qs2.isEmpty {
                      completion(.success(ResolveKodikOutput(qualities: qs2, previewImageUrl: preview, thumbnails: thumbs.isEmpty ? nil : thumbs)))
                      return
                    }
                  }
                  completion(.failure(self.makeError("Kodik поток недоступен (HTTP \(s2))")))
                }
                return
              }
              completion(.failure(self.makeError("Kodik поток недоступен (HTTP 404)")))
            }.resume()
            return
          }
          completion(.failure(self.makeError("Kodik поток недоступен (HTTP \(fStatus))")))
        }
      }.resume()
    }

    // 1-RTT Fast Path using cached domain signs + path-extracted {type, id, hash}
    stateQueue.async { [weak self] in
      guard let self else { return }
      self.hydrateKodikSignsLocked()
      let nowMs = Date().timeIntervalSince1970 * 1000
      if let sign = self.kodikSignsByOrigin[origin],
         sign.expiresAtMs > nowMs + 900_000,
         let re = try? NSRegularExpression(pattern: "/(video|seria)/(\\d+)/([a-f0-9]{16,64})(?:/|\\?|$)", options: .caseInsensitive),
         let m = re.firstMatch(in: iframeUrl, range: NSRange(iframeUrl.startIndex..., in: iframeUrl)),
         m.numberOfRanges == 4,
         let r1 = Range(m.range(at: 1), in: iframeUrl),
         let r2 = Range(m.range(at: 2), in: iframeUrl),
         let r3 = Range(m.range(at: 3), in: iframeUrl)
      {
        let vType = String(iframeUrl[r1]).lowercased()
        let vId = String(iframeUrl[r2])
        let vHash = String(iframeUrl[r3])
        let ep = sign.endpoint.isEmpty ? self.kodikEndpoint : sign.endpoint

        self.postKodikFtor(origin: origin, endpoint: ep, iframeUrl: iframeUrl, sign: sign, vType: vType, vId: vId, vHash: vHash) { status, json in
          if let json {
            let qs = self.parseKodikLinks(json, origin: origin)
            if !qs.isEmpty {
              completion(.success(ResolveKodikOutput(qualities: qs, previewImageUrl: nil, thumbnails: nil)))
              return
            }
          }
          if status == 400 || status == 403 || status == 404 {
            self.stateQueue.async { self.kodikSignsByOrigin.removeValue(forKey: origin) }
          }
          runBootstrap()
        }
        return
      }
      runBootstrap()
    }
  }

  /// Lightweight native preview-frame fetch for Kodik episodes using the shared HTTP/2+3 `URLSession`.
  /// Opportunistically seeds the native ~24h Kodik sign cache if empty so subsequent Play is 1-RTT.
  func fetchKodikPreview(
    iframeUrl rawUrl: String,
    completion: @escaping (String?) -> Void
  ) {
    let iframeUrl = normalizeProtocol(rawUrl)
    let origin = extractOrigin(from: iframeUrl, fallback: "https://kodikplayer.com")
    guard let url = URL(string: iframeUrl) else {
      completion(nil)
      return
    }
    var req = URLRequest(url: url, timeoutInterval: 7.0)
    req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
    req.setValue(Self.yummyReferer, forHTTPHeaderField: "Referer")

    session.dataTask(with: req) { [weak self] data, response, _ in
      guard let self else {
        completion(nil)
        return
      }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard status >= 200, status < 300, let data, let html = String(data: data, encoding: .utf8) else {
        completion(nil)
        return
      }

      // Opportunistically seed native sign cache if not populated yet
      self.stateQueue.async {
        self.hydrateKodikSignsLocked()
        let nowMs = Date().timeIntervalSince1970 * 1000
        let existing = self.kodikSignsByOrigin[origin]
        if existing == nil || existing!.expiresAtMs <= nowMs + 900_000 {
          if let upStr = self.firstRegexCapture("urlParams\\s*=\\s*'([^']+)'", in: html),
             let upData = upStr.data(using: .utf8),
             let up = try? JSONSerialization.jsonObject(with: upData) as? [String: Any],
             let dSign = up["d_sign"] as? String, !dSign.isEmpty,
             let pdSign = up["pd_sign"] as? String, !pdSign.isEmpty,
             let refSign = up["ref_sign"] as? String, !refSign.isEmpty
          {
            let d = (up["d"] as? String) ?? "ru.yummyani.me"
            let pd = (up["pd"] as? String) ?? "kodikplayer.com"
            let rawRef = (up["ref"] as? String) ?? ""
            let decodedRef = rawRef.removingPercentEncoding ?? rawRef
            let expMs = min(
              self.parseKodikSignExpiryMs(dSign),
              self.parseKodikSignExpiryMs(pdSign),
              self.parseKodikSignExpiryMs(refSign)
            )
            let sign = KodikSignSessionSwift(
              origin: origin,
              endpoint: self.kodikEndpoint,
              d: d,
              d_sign: dSign,
              pd: pd,
              pd_sign: pdSign,
              ref: decodedRef,
              ref_sign: refSign,
              expiresAtMs: expMs
            )
            self.persistKodikSignLocked(sign)
          }
        }
      }

      var thumbs: [String] = []
      if let thumbArrStr = self.firstRegexCapture("thumbnails\\s*=\\s*(\\[[^\\]]+\\])", in: html),
         let td = thumbArrStr.data(using: .utf8),
         let arr = try? JSONSerialization.jsonObject(with: td) as? [String]
      {
        thumbs = arr.map { self.normalizeProtocol($0) }.filter { !$0.isEmpty }
      }
      let preview = thumbs.isEmpty ? nil : thumbs[min(2, thumbs.count / 2)]
      completion(preview)
    }.resume()
  }

  // MARK: - 3. Native CVH Resolver

  func prewarmCvhPlaylist(animeId: String) {
    guard !animeId.isEmpty else { return }
    fetchCvhPlaylist(animeId: animeId) { _ in }
  }

  private func fetchCvhPlaylist(
    animeId: String,
    completion: @escaping (Result<[CvhPlaylistItemSwift], Error>) -> Void
  ) {
    stateQueue.async { [weak self] in
      guard let self else { return }
      if let cached = self.cvhPlaylistCache[animeId],
         Date().timeIntervalSince(cached.fetchedAt) < 900 {
        completion(.success(cached.items))
        return
      }
      if self.cvhPlaylistInflight[animeId] != nil {
        self.cvhPlaylistInflight[animeId]?.append(completion)
        return
      }
      self.cvhPlaylistInflight[animeId] = [completion]

      let enc = animeId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? animeId
      guard let url = URL(string: "https://plapi.cdnvideohub.com/api/v1/player/sv/playlist?pub=745&aggr=mali&id=\(enc)") else {
        let waiters = self.cvhPlaylistInflight.removeValue(forKey: animeId) ?? []
        for w in waiters { w(.failure(self.makeError("CVH: некорректный anime_id"))) }
        return
      }
      var req = URLRequest(url: url, timeoutInterval: 9.0)
      req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
      req.setValue("application/json", forHTTPHeaderField: "Accept")
      req.setValue(Self.yummyOrigin, forHTTPHeaderField: "Origin")
      req.setValue(Self.yummyReferer, forHTTPHeaderField: "Referer")

      self.session.dataTask(with: req) { [weak self] data, response, error in
        guard let self else { return }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let result: Result<[CvhPlaylistItemSwift], Error>
        if let error {
          result = .failure(error)
        } else if status < 200 || status >= 300 || data == nil {
          result = .failure(self.makeError("CVH плейлист недоступен (HTTP \(status))"))
        } else if let obj = try? JSONSerialization.jsonObject(with: data!) as? [String: Any],
                  let rawItems = obj["items"] as? [[String: Any]]
        {
          let parsed = rawItems.compactMap { it -> CvhPlaylistItemSwift? in
            let vkId = (it["vkId"] as? String) ?? (it["vkId"] as? Int).map(String.init) ?? ""
            guard !vkId.isEmpty else { return nil }
            return CvhPlaylistItemSwift(
              vkId: vkId,
              voiceStudio: (it["voiceStudio"] as? String) ?? "",
              voiceType: (it["voiceType"] as? String) ?? "",
              episode: it["episode"] as? Int,
              season: it["season"] as? Int
            )
          }
          result = .success(parsed)
        } else {
          result = .success([])
        }

        self.stateQueue.async {
          if case .success(let items) = result, !items.isEmpty {
            self.cvhPlaylistCache[animeId] = (items: items, fetchedAt: Date())
          }
          let waiters = self.cvhPlaylistInflight.removeValue(forKey: animeId) ?? []
          for w in waiters { w(result) }
        }
      }.resume()
    }
  }

  private func matchCvhItem(
    items: [CvhPlaylistItemSwift],
    dubbingCode: String,
    dubbingName: String,
    episodeStr: String,
    seasonStr: String?
  ) -> CvhPlaylistItemSwift? {
    var pool = items
    if let epNum = Int(episodeStr) {
      let epMatches = pool.filter { $0.episode == nil || $0.episode == epNum }
      if !epMatches.isEmpty { pool = epMatches }
    }
    if let seasonStr, let sNum = Int(seasonStr) {
      let sMatches = pool.filter { $0.season == sNum }
      if !sMatches.isEmpty { pool = sMatches }
    }

    func norm(_ s: String) -> String {
      s.lowercased().filter { $0.isLetter || $0.isNumber }
    }
    let cleanDub = dubbingName.replacingOccurrences(of: "^Озвучка\\s+", with: "", options: [.regularExpression, .caseInsensitive])
    let targetCode = norm(dubbingCode)
    let targetName = norm(cleanDub)
    let wantSub = dubbingCode.lowercased().contains("субтитр") || dubbingCode.lowercased().contains("sub")
      || dubbingName.lowercased().contains("субтитр") || dubbingName.lowercased().contains("sub")

    if let exact = pool.first(where: {
      let st = norm($0.voiceStudio)
      return !st.isEmpty && (st == targetCode || st == targetName)
    }) { return exact }

    if let partial = pool.first(where: {
      let st = norm($0.voiceStudio)
      return !st.isEmpty && (
        (!targetCode.isEmpty && (st.contains(targetCode) || targetCode.contains(st))) ||
        (!targetName.isEmpty && (st.contains(targetName) || targetName.contains(st)))
      )
    }) { return partial }

    if wantSub, let subItem = pool.first(where: {
      let vt = $0.voiceType.lowercased()
      let st = $0.voiceStudio.lowercased()
      return vt.contains("sub") || vt.contains("суб") || st.contains("суб")
    }) { return subItem }

    return pool.first
  }

  func resolveCvh(
    input: ResolveCvhInput,
    completion: @escaping (Result<ResolveCvhOutput, Error>) -> Void
  ) {
    let iframeUrl = normalizeProtocol(input.iframeUrl)
    let q = parseQueryParams(iframeUrl)
    guard let cvhAnimeId = q["anime_id"], !cvhAnimeId.isEmpty else {
      completion(.failure(makeError("CVH: отсутствует anime_id")))
      return
    }

    fetchCvhPlaylist(animeId: cvhAnimeId) { [weak self] plRes in
      guard let self else { return }
      switch plRes {
      case .failure(let err):
        completion(.failure(err))
      case .success(let items):
        guard let matched = self.matchCvhItem(
          items: items,
          dubbingCode: q["dubbing_code"] ?? "",
          dubbingName: q["dubbing"] ?? input.dubbing ?? "",
          episodeStr: q["episode"] ?? input.episode ?? "1",
          seasonStr: q["season"] ?? input.season
        ) else {
          completion(.failure(self.makeError("CVH: серия не найдена в плейлисте")))
          return
        }

        let encVk = matched.vkId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? matched.vkId
        guard let url = URL(string: "https://plapi.cdnvideohub.com/api/v1/player/sv/video/\(encVk)") else {
          completion(.failure(self.makeError("CVH: некорректный ID видео")))
          return
        }
        var req = URLRequest(url: url, timeoutInterval: 9.0)
        req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(Self.yummyOrigin, forHTTPHeaderField: "Origin")
        req.setValue(Self.yummyReferer, forHTTPHeaderField: "Referer")

        self.session.dataTask(with: req) { [weak self] data, response, error in
          guard let self else { return }
          if let error {
            completion(.failure(error))
            return
          }
          let status = (response as? HTTPURLResponse)?.statusCode ?? 0
          guard status >= 200, status < 300, let data,
                let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
          else {
            completion(.failure(self.makeError("CVH видео недоступно (HTTP \(status))")))
            return
          }

          let sources = (obj["sources"] as? [String: Any]) ?? [:]
          let hlsUrl = self.normalizeProtocol(sources["hlsUrl"] as? String)
          let preview = self.normalizeProtocol(obj["thumbUrl"] as? String)
          let duration = obj["duration"] as? Double ?? (obj["duration"] as? Int).map(Double.init)
          let headers = ["User-Agent": Self.iosSafariUA, "Referer": Self.yummyReferer]

          var qualities: [NativeStreamQualityOut] = []
          if !hlsUrl.isEmpty {
            qualities.append(NativeStreamQualityOut(
              label: "Авто",
              height: 0,
              url: hlsUrl,
              contentType: "hls",
              headers: headers
            ))
          } else {
            let mp4Candidates: [(String, Int, String?)] = [
              ("4K", 2160, sources["mpeg4kUrl"] as? String),
              ("2K", 1440, (sources["mpeg2kUrl"] as? String) ?? (sources["mpegQhdUrl"] as? String)),
              ("1080p", 1080, sources["mpegFullHdUrl"] as? String),
              ("720p", 720, sources["mpegHighUrl"] as? String),
              ("480p", 480, sources["mpegMediumUrl"] as? String),
              ("360p", 360, sources["mpegLowUrl"] as? String),
              ("240p", 240, sources["mpegLowestUrl"] as? String),
            ]
            for (lbl, h, raw) in mp4Candidates {
              let clean = self.normalizeProtocol(raw)
              if !clean.isEmpty {
                qualities.append(NativeStreamQualityOut(
                  label: lbl, height: h, url: clean, contentType: "progressive", headers: headers
                ))
              }
            }
          }

          guard !qualities.isEmpty else {
            completion(.failure(self.makeError("CVH не вернул поток")))
            return
          }
          completion(.success(ResolveCvhOutput(
            qualities: qualities,
            previewImageUrl: preview.isEmpty ? nil : preview,
            durationSec: duration,
            hlsUrl: hlsUrl.isEmpty ? nil : hlsUrl
          )))
        }.resume()
      }
    }
  }

  // MARK: - 4. Native Aksor Resolver (API + MPD XML -> Local HLS v7 Manifests directly in Swift)

  private struct AksorParsedAdaptation {
    let isVideo: Bool
    let codecs: String
    let bandwidth: Int
    let width: Int?
    let height: Int?
    let frameRate: Double?
    let initUrl: String
    let segments: [(url: String, durationSec: Double)]
    let targetDuration: Int
  }

  private func xmlAttr(_ tag: String, name: String) -> String? {
    firstRegexCapture("\\b\(name)=[\"']([^\"']+)[\"']", in: tag)
  }

  private func parseIsoDurationSec(_ raw: String?) -> Double {
    guard let raw, !raw.isEmpty else { return 0 }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let re = try? NSRegularExpression(pattern: "^PT(?:(\\d+(?:\\.\\d+)?)H)?(?:(\\d+(?:\\.\\d+)?)M)?(?:(\\d+(?:\\.\\d+)?)S)?$", options: .caseInsensitive),
          let m = re.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed))
    else { return 0 }
    func num(_ idx: Int) -> Double {
      guard m.range(at: idx).location != NSNotFound,
            let r = Range(m.range(at: idx), in: trimmed)
      else { return 0 }
      return Double(trimmed[r]) ?? 0
    }
    return num(1) * 3600 + num(2) * 60 + num(3)
  }

  private func parseFrameRate(_ raw: String?) -> Double? {
    guard let raw, !raw.isEmpty else { return nil }
    if let slash = raw.firstIndex(of: "/") {
      let a = Double(raw[..<slash]) ?? 0
      let b = Double(raw[raw.index(after: slash)...]) ?? 0
      if a > 0 && b > 0 {
        let fps = a / b
        if fps > 0 && fps <= 240 { return fps }
      }
      return nil
    }
    if let n = Double(raw), n > 0, n <= 240 { return n }
    return nil
  }

  private func joinMpdUrl(_ baseDir: String, rel: String) -> String {
    let clean = rel.trimmingCharacters(in: .whitespacesAndNewlines)
    if clean.lowercased().hasPrefix("http://") || clean.lowercased().hasPrefix("https://") { return clean }
    if clean.hasPrefix("//") { return "https:\(clean)" }
    if clean.hasPrefix("/") {
      let orig = extractOrigin(from: baseDir)
      return orig.isEmpty ? "\(baseDir)\(clean.drop(while: { $0 == "/" }))" : "\(orig)\(clean)"
    }
    if clean.hasPrefix("./") { return "\(baseDir)\(clean.dropFirst(2))" }
    return "\(baseDir)\(clean)"
  }

  private func resolveDashTemplate(_ template: String, repId: String, number: Int? = nil, time: Int64? = nil) -> String {
    var out = template.replacingOccurrences(of: "$RepresentationID$", with: repId)
    if let number, let re = try? NSRegularExpression(pattern: "\\$Number(?:%0(\\d+)d)?\\$") {
      let ns = out as NSString
      let matches = re.matches(in: out, range: NSRange(location: 0, length: ns.length))
      for m in matches.reversed() {
        var repl = String(number)
        if m.range(at: 1).location != NSNotFound, let w = Int(ns.substring(with: m.range(at: 1))), repl.count < w {
          repl = String(repeating: "0", count: w - repl.count) + repl
        }
        out = (out as NSString).replacingCharacters(in: m.range, with: repl)
      }
    }
    if let time, let re = try? NSRegularExpression(pattern: "\\$Time(?:%0(\\d+)d)?\\$") {
      let ns = out as NSString
      let matches = re.matches(in: out, range: NSRange(location: 0, length: ns.length))
      for m in matches.reversed() {
        var repl = String(time)
        if m.range(at: 1).location != NSNotFound, let w = Int(ns.substring(with: m.range(at: 1))), repl.count < w {
          repl = String(repeating: "0", count: w - repl.count) + repl
        }
        out = (out as NSString).replacingCharacters(in: m.range, with: repl)
      }
    }
    return out
  }

  private func convertAksorMpdToEntries(streamKey: String, mpdUrl: String, mpdXml: String) -> (masterPath: String, entries: [String: String])? {
    let fallbackBaseDir: String
    if let slash = mpdUrl.lastIndex(of: "/") {
      fallbackBaseDir = String(mpdUrl[...slash])
    } else {
      fallbackBaseDir = "\(mpdUrl)/"
    }

    let mpdOpen = firstRegexCapture("(<MPD\\b[^>]*>)", in: mpdXml, options: .caseInsensitive) ?? ""
    let mpdDurationSec = parseIsoDurationSec(xmlAttr(mpdOpen, name: "mediaPresentationDuration"))

    let preAdapt = mpdXml.components(separatedBy: "<AdaptationSet").first ?? ""
    let rootBaseRaw = firstRegexCapture("<BaseURL[^>]*>([^<]+)</BaseURL>", in: preAdapt, options: .caseInsensitive)
    let rootBaseDir: String = {
      guard let rootBaseRaw else { return fallbackBaseDir }
      let joined = joinMpdUrl(fallbackBaseDir, rel: rootBaseRaw)
      return joined.hasSuffix("/") ? joined : "\(joined)/"
    }()

    guard let adaptRe = try? NSRegularExpression(pattern: "<AdaptationSet\\b[\\s\\S]*?</AdaptationSet>") else { return nil }
    let adaptMatches = adaptRe.matches(in: mpdXml, range: NSRange(mpdXml.startIndex..., in: mpdXml))

    var video: AksorParsedAdaptation?
    var audio: AksorParsedAdaptation?

    for am in adaptMatches {
      guard let r = Range(am.range, in: mpdXml) else { continue }
      let block = String(mpdXml[r])
      guard let openTag = firstRegexCapture("(<AdaptationSet\\b[^>]*>)", in: block),
            let repRe = try? NSRegularExpression(pattern: "<Representation\\b[^>]*>")
      else { continue }
      let repMatches = repRe.matches(in: block, range: NSRange(block.startIndex..., in: block))
      guard !repMatches.isEmpty else { continue }

      // Pick best Apple-native representation (highest height/bandwidth with avc1/hvc1/mp4a)
      var bestRepTag = ""
      var bestScore: Int64 = -1
      for rm in repMatches {
        guard let rr = Range(rm.range, in: block) else { continue }
        let tag = String(block[rr])
        let codecs = (xmlAttr(tag, name: "codecs") ?? "").lowercased()
        let isApple = codecs.isEmpty || codecs.hasPrefix("avc1") || codecs.hasPrefix("hvc1") || codecs.hasPrefix("mp4a")
        let h = Int64(xmlAttr(tag, name: "height") ?? "0") ?? 0
        let bw = Int64(xmlAttr(tag, name: "bandwidth") ?? "0") ?? 0
        let score = (isApple ? 1_000_000_000 : 0) + h * 100_000 + min(bw, 99_999)
        if score > bestScore {
          bestScore = score
          bestRepTag = tag
        }
      }
      if bestRepTag.isEmpty { continue }

      let mime = xmlAttr(bestRepTag, name: "mimeType") ?? xmlAttr(openTag, name: "mimeType") ?? ""
      let contentType = xmlAttr(openTag, name: "contentType") ?? ""
      let isVideo = contentType == "video" || mime.hasPrefix("video/")
      let isAudio = contentType == "audio" || mime.hasPrefix("audio/")
      if !isVideo && !isAudio { continue }
      if isVideo && video != nil { continue }
      if isAudio && audio != nil { continue }

      guard let segTag = firstRegexCapture("(<SegmentTemplate\\b[^>]*>)", in: block),
            let initTpl = xmlAttr(segTag, name: "initialization"),
            let mediaTpl = xmlAttr(segTag, name: "media")
      else { continue }

      let blockBaseRaw = firstRegexCapture("<BaseURL[^>]*>([^<]+)</BaseURL>", in: block, options: .caseInsensitive)
      let effectiveBase: String = {
        guard let blockBaseRaw else { return rootBaseDir }
        let joined = joinMpdUrl(rootBaseDir, rel: blockBaseRaw)
        return joined.hasSuffix("/") ? joined : "\(joined)/"
      }()

      let repId = xmlAttr(bestRepTag, name: "id") ?? "0"
      let timescale = max(1, Int64(xmlAttr(segTag, name: "timescale") ?? "1") ?? 1)
      let startNumber = Int(xmlAttr(segTag, name: "startNumber") ?? "1") ?? 1
      let initUrl = joinMpdUrl(effectiveBase, rel: resolveDashTemplate(initTpl, repId: repId))

      var segments: [(url: String, durationSec: Double)] = []
      var maxDur: Double = 1
      var segNumber = startNumber
      var currentTime: Int64 = 0

      if let sRe = try? NSRegularExpression(pattern: "<S\\b([^>]*?)(?:/>|></S>)") {
        let sMatches = sRe.matches(in: block, range: NSRange(block.startIndex..., in: block))
        for sm in sMatches {
          guard let sr = Range(sm.range(at: 1), in: block) else { continue }
          let attrs = String(block[sr])
          if let tStr = xmlAttr(attrs, name: "t"), let parsedT = Int64(tStr) {
            currentTime = parsedT
          }
          let d = Int64(xmlAttr(attrs, name: "d") ?? "0") ?? 0
          if d <= 0 { continue }
          let rCount = Int(xmlAttr(attrs, name: "r") ?? "0") ?? 0
          let repeatCount = rCount >= 0 ? rCount + 1 : 1
          let durSec = Double(d) / Double(timescale)
          if durSec > maxDur { maxDur = durSec }
          for _ in 0..<repeatCount {
            let segUrl = joinMpdUrl(effectiveBase, rel: resolveDashTemplate(mediaTpl, repId: repId, number: segNumber, time: currentTime))
            segments.append((url: segUrl, durationSec: durSec))
            segNumber += 1
            currentTime += d
          }
        }
      }

      if segments.isEmpty, let fixedDur = Int64(xmlAttr(segTag, name: "duration") ?? "0"), fixedDur > 0, mpdDurationSec > 0 {
        let segDurSec = Double(fixedDur) / Double(timescale)
        let totalCount = Int(ceil(mpdDurationSec / segDurSec))
        maxDur = segDurSec
        for i in 0..<totalCount {
          let remaining = mpdDurationSec - Double(i) * segDurSec
          let durSec = (i == totalCount - 1 && remaining > 0) ? remaining : segDurSec
          let segUrl = joinMpdUrl(effectiveBase, rel: resolveDashTemplate(mediaTpl, repId: repId, number: startNumber + i))
          segments.append((url: segUrl, durationSec: durSec))
        }
      }

      if segments.isEmpty { continue }

      let parsed = AksorParsedAdaptation(
        isVideo: isVideo,
        codecs: xmlAttr(bestRepTag, name: "codecs") ?? (isVideo ? "avc1.640028" : "mp4a.40.2"),
        bandwidth: Int(xmlAttr(bestRepTag, name: "bandwidth") ?? (isVideo ? "4000000" : "192000")) ?? (isVideo ? 4_000_000 : 192_000),
        width: xmlAttr(bestRepTag, name: "width").flatMap(Int.init),
        height: xmlAttr(bestRepTag, name: "height").flatMap(Int.init),
        frameRate: parseFrameRate(xmlAttr(bestRepTag, name: "frameRate") ?? xmlAttr(openTag, name: "frameRate")),
        initUrl: initUrl,
        segments: segments,
        targetDuration: max(1, Int(ceil(maxDur)))
      )
      if isVideo { video = parsed } else { audio = parsed }
    }

    guard let video else { return nil }

    func buildMedia(_ a: AksorParsedAdaptation) -> String {
      var lines: [String] = [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        "#EXT-X-TARGETDURATION:\(a.targetDuration)",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        "#EXT-X-MAP:URI=\"\(a.initUrl)\"",
      ]
      lines.reserveCapacity(a.segments.count * 2 + 8)
      for seg in a.segments {
        lines.append(String(format: "#EXTINF:%.6f,", seg.durationSec))
        lines.append(seg.url)
      }
      lines.append("#EXT-X-ENDLIST")
      return lines.joined(separator: "\n") + "\n"
    }

    let safeKey = streamKey.map { ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") ? $0 : "_" }
    let safeKeyStr = String(safeKey)
    let videoPath = "/aksor/\(safeKeyStr)/video.m3u8"
    let audioPath = "/aksor/\(safeKeyStr)/audio.m3u8"
    let masterPath = "/aksor/\(safeKeyStr)/master.m3u8"

    var entries: [String: String] = [videoPath: buildMedia(video)]
    var masterLines: [String] = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"]
    let codecs = audio != nil ? "\(video.codecs),\(audio!.codecs)" : video.codecs
    if let audio {
      entries[audioPath] = buildMedia(audio)
      masterLines.append("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio\",NAME=\"Audio\",DEFAULT=YES,AUTOSELECT=YES,URI=\"\(audioPath)\"")
    }
    let resPart = (video.width != nil && video.height != nil) ? ",RESOLUTION=\(video.width!)x\(video.height!)" : ""
    let fpsPart = video.frameRate.map { String(format: ",FRAME-RATE=%.3f", $0) } ?? ""
    let audioPart = audio != nil ? ",AUDIO=\"audio\"" : ""
    masterLines.append("#EXT-X-STREAM-INF:BANDWIDTH=\(video.bandwidth + (audio?.bandwidth ?? 0)),CODECS=\"\(codecs)\"\(resPart)\(fpsPart)\(audioPart)")
    masterLines.append(videoPath)
    entries[masterPath] = masterLines.joined(separator: "\n") + "\n"
    return (masterPath: masterPath, entries: entries)
  }

  func resolveAksorQualityMpd(
    videoId: Int,
    label: String,
    mpdUrl: String,
    registerManifests: @escaping ([String: String], @escaping (Result<String, Error>) -> Void) -> Void,
    completion: @escaping (Result<String, Error>) -> Void
  ) {
    guard let url = URL(string: mpdUrl) else {
      completion(.failure(makeError("Aksor: некорректный MPD URL")))
      return
    }
    var req = URLRequest(url: url, timeoutInterval: 9.0)
    req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
    req.setValue("https://player.aksor.tv/", forHTTPHeaderField: "Referer")

    session.dataTask(with: req) { [weak self] data, response, error in
      guard let self else { return }
      if let error {
        completion(.failure(error))
        return
      }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard status >= 200, status < 300, let data, let mpdXml = String(data: data, encoding: .utf8) else {
        completion(.failure(self.makeError("Aksor поток недоступен (HTTP \(status))")))
        return
      }
      guard let converted = self.convertAksorMpdToEntries(streamKey: "v\(videoId)_\(label)", mpdUrl: mpdUrl, mpdXml: mpdXml) else {
        completion(.failure(self.makeError("Не удалось преобразовать Aksor DASH в HLS")))
        return
      }
      registerManifests(converted.entries) { regRes in
        switch regRes {
        case .success(let baseUrl):
          completion(.success("\(baseUrl)\(converted.masterPath)"))
        case .failure(let err):
          completion(.failure(err))
        }
      }
    }.resume()
  }

  func resolveAksor(
    input: ResolveAksorInput,
    registerManifests: @escaping ([String: String], @escaping (Result<String, Error>) -> Void) -> Void,
    completion: @escaping (Result<ResolveAksorOutput, Error>) -> Void
  ) {
    let iframeUrl = normalizeProtocol(input.iframeUrl)
    guard let aksorId = firstRegexCapture("/video/([a-zA-Z0-9_-]+)", in: iframeUrl), !aksorId.isEmpty else {
      completion(.failure(makeError("Aksor: некорректный ID видео")))
      return
    }
    let encId = aksorId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? aksorId
    guard let url = URL(string: "https://player.aksor.tv/api/video/\(encId)") else {
      completion(.failure(makeError("Aksor: некорректный URL")))
      return
    }
    var req = URLRequest(url: url, timeoutInterval: 9.0)
    req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
    req.setValue("application/json", forHTTPHeaderField: "Accept")
    req.setValue("https://player.aksor.tv/", forHTTPHeaderField: "Referer")

    session.dataTask(with: req) { [weak self] data, response, error in
      guard let self else { return }
      if let error {
        completion(.failure(error))
        return
      }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard status >= 200, status < 300, let data,
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else {
        completion(.failure(self.makeError("Aksor API ошибка (HTTP \(status))")))
        return
      }

      let qMap = (json["qualities"] as? [String: Any]) ?? [:]
      let candidates: [(String, Int, String?)] = [
        ("4K", 2160, qMap["q4k"] as? String),
        ("2K", 1440, qMap["q2k"] as? String),
        ("1080p", 1080, qMap["q1080"] as? String),
        ("720p", 720, qMap["q720"] as? String),
        ("480p", 480, qMap["q480"] as? String),
        ("360p", 360, qMap["q360"] as? String),
      ]

      var qualities: [NativeStreamQualityOut] = []
      for (label, height, rawUrl) in candidates {
        let clean = self.normalizeProtocol(rawUrl)
        if clean.isEmpty { continue }
        let lower = clean.lowercased()
        let isMpd = lower.contains(".mpd")
        let isM3u8 = lower.contains(".m3u8")
        qualities.append(NativeStreamQualityOut(
          label: label,
          height: height,
          url: isMpd ? "" : clean,
          contentType: (isMpd || isM3u8) ? "hls" : "progressive",
          headers: ["Referer": "https://player.aksor.tv/"],
          mpdUrl: isMpd ? clean : nil
        ))
      }

      guard !qualities.isEmpty else {
        completion(.failure(self.makeError("Aksor не вернул доступных качеств")))
        return
      }

      let pref = input.preferredQuality ?? 0
      let targetIdx: Int = {
        if pref <= 0 { return 0 }
        if let exact = qualities.firstIndex(where: { $0.height == pref }) { return exact }
        if let notHigher = qualities.firstIndex(where: { $0.height > 0 && $0.height <= pref }) { return notHigher }
        return 0
      }()

      let opStart = (json["opening_start"] as? Double) ?? (json["opening_start"] as? Int).map(Double.init) ?? 0
      let opLen = (json["opening_length"] as? Double) ?? (json["opening_length"] as? Int).map(Double.init) ?? 0
      let edStart = (json["ending_start"] as? Double) ?? (json["ending_start"] as? Int).map(Double.init) ?? 0
      let edLen = (json["ending_length"] as? Double) ?? (json["ending_length"] as? Int).map(Double.init) ?? 0
      let skips: NativeSkips? = (opLen > 0 || edLen > 0) ? NativeSkips(
        opening: opLen > 0 ? NativeSkipInterval(start: opStart, end: opStart + opLen) : nil,
        ending: edLen > 0 ? NativeSkipInterval(start: edStart, end: edStart + edLen) : nil
      ) : nil

      let target = qualities[targetIdx]
      if target.url.isEmpty, let mpdUrl = target.mpdUrl {
        self.resolveAksorQualityMpd(
          videoId: input.videoId,
          label: target.label,
          mpdUrl: mpdUrl,
          registerManifests: registerManifests
        ) { mpdRes in
          switch mpdRes {
          case .failure(let err):
            completion(.failure(err))
          case .success(let localHlsUrl):
            qualities[targetIdx] = NativeStreamQualityOut(
              label: target.label,
              height: target.height,
              url: localHlsUrl,
              contentType: "hls",
              headers: target.headers,
              mpdUrl: target.mpdUrl
            )
            completion(.success(ResolveAksorOutput(qualities: qualities, defaultQualityIndex: targetIdx, skips: skips)))
          }
        }
      } else {
        completion(.success(ResolveAksorOutput(qualities: qualities, defaultQualityIndex: targetIdx, skips: skips)))
      }
    }.resume()
  }

  // MARK: - 5. Native VK Resolver (Hedged vkvideo.ru + vk.com + Native CP1251)

  private func extractVkErrorMessage(_ raw: String) -> String? {
    guard let m = firstRegexCapture("\"payload\"\\s*:\\s*\\[\\s*\"?8\"?\\s*,\\s*\\[\\s*\"([^\"]+)\"", in: raw) else {
      return nil
    }
    var cleaned = m.replacingOccurrences(of: "\\\"", with: "\"")
    cleaned = cleaned.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
    if let re = try? NSRegularExpression(pattern: "<[^>]+>") {
      cleaned = re.stringByReplacingMatches(in: cleaned, range: NSRange(cleaned.startIndex..., in: cleaned), withTemplate: " ")
    }
    cleaned = cleaned.replacingOccurrences(of: "\u{00a0}", with: " ")
    if let wsRe = try? NSRegularExpression(pattern: "\\s+") {
      cleaned = wsRe.stringByReplacingMatches(in: cleaned, range: NSRange(cleaned.startIndex..., in: cleaned), withTemplate: " ")
    }
    cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
    return cleaned.isEmpty ? nil : cleaned
  }

  func resolveVk(
    input: ResolveVkInput,
    completion: @escaping (Result<ResolveVkOutput, Error>) -> Void
  ) {
    let iframeUrl = normalizeProtocol(input.iframeUrl)
    let q = parseQueryParams(iframeUrl)
    let hash = (q["hash"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    var vkKey: String?
    if let oid = q["oid"], !oid.isEmpty, let id = q["id"], !id.isEmpty {
      vkKey = "\(oid)_\(id)"
    } else if let id = q["id"], !id.isEmpty {
      let clean = id.replacingOccurrences(of: "^video", with: "", options: [.regularExpression, .caseInsensitive])
      if clean.contains("_") { vkKey = clean }
    }
    if vkKey == nil {
      vkKey = firstRegexCapture("video(-?\\d+_\\d+)", in: iframeUrl, options: .caseInsensitive)
    }

    guard let vkKey else {
      completion(.success(ResolveVkOutput(qualities: [], previewImageUrl: nil, timelineThumbsRaw: nil, hlsUrl: nil, dmcaError: nil, softError: nil)))
      return
    }

    func fetchHost(_ host: String, cb: @escaping (ResolveVkOutput?) -> Void) {
      guard let url = URL(string: "\(host)/al_video.php") else { cb(nil); return }
      var pairs: [(String, String)] = [
        ("act", "show"),
        ("al", "1"),
        ("video", vkKey),
        ("module", "video"),
      ]
      if !hash.isEmpty { pairs.append(("hash", hash)) }

      var req = URLRequest(url: url, timeoutInterval: 8.0)
      req.httpMethod = "POST"
      req.httpBody = formEncode(pairs)
      req.setValue(Self.desktopChromeUA, forHTTPHeaderField: "User-Agent")
      req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
      req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
      req.setValue(host, forHTTPHeaderField: "Origin")
      req.setValue("\(host)/video\(vkKey)", forHTTPHeaderField: "Referer")

      session.dataTask(with: req) { [weak self] data, response, error in
        guard let self, error == nil,
              let http = response as? HTTPURLResponse, http.statusCode >= 200, http.statusCode < 300,
              let data
        else { cb(nil); return }

        let ct = (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
        let raw: String
        if ct.contains("1251"), let cp = String(data: data, encoding: .windowsCP1251) {
          raw = cp
        } else {
          raw = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .windowsCP1251) ?? ""
        }
        if raw.isEmpty { cb(nil); return }

        let hlsUrl = self.normalizeProtocol(
          self.firstRegexCapture("\"hls\"\\s*:\\s*\"([^\"]+)\"", in: raw)
            ?? self.firstRegexCapture("\"hls_ondemand\"\\s*:\\s*\"([^\"]+)\"", in: raw)
        )
        let preview = self.normalizeProtocol(
          self.firstRegexCapture("\"first_frame_800\"\\s*:\\s*\"([^\"]+)\"", in: raw)
            ?? self.firstRegexCapture("\"jpg\"\\s*:\\s*\"([^\"]+)\"", in: raw)
        )
        let thumbsRaw = self.firstRegexCapture("\"timeline_thumbs\"\\s*:\\s*\"([^\"]+)\"", in: raw)
        let headers = ["User-Agent": Self.desktopChromeUA]

        if !hlsUrl.isEmpty {
          cb(ResolveVkOutput(
            qualities: [NativeStreamQualityOut(label: "Авто", height: 0, url: hlsUrl, contentType: "hls", headers: headers)],
            previewImageUrl: preview.isEmpty ? nil : preview,
            timelineThumbsRaw: thumbsRaw,
            hlsUrl: hlsUrl,
            dmcaError: nil,
            softError: nil
          ))
          return
        }

        var mp4Qualities: [NativeStreamQualityOut] = []
        for (k, h) in [("url1080", 1080), ("url720", 720), ("url480", 480), ("url360", 360), ("url240", 240)] {
          let u = self.normalizeProtocol(self.firstRegexCapture("\"\(k)\"\\s*:\\s*\"([^\"]+)\"", in: raw))
          if !u.isEmpty {
            mp4Qualities.append(NativeStreamQualityOut(label: "\(h)p", height: h, url: u, contentType: "progressive", headers: headers))
          }
        }
        if !mp4Qualities.isEmpty {
          cb(ResolveVkOutput(
            qualities: mp4Qualities,
            previewImageUrl: preview.isEmpty ? nil : preview,
            timelineThumbsRaw: thumbsRaw,
            hlsUrl: nil,
            dmcaError: nil,
            softError: nil
          ))
          return
        }

        if let errMsg = self.extractVkErrorMessage(raw) {
          let low = errMsg.lowercased()
          let isDmca = low.contains("изъят") || low.contains("правовлад") || low.contains("removed")
            || low.contains("copyright") || low.contains("удален") || low.contains("доступ")
          cb(ResolveVkOutput(
            qualities: [],
            previewImageUrl: preview.isEmpty ? nil : preview,
            timelineThumbsRaw: thumbsRaw,
            hlsUrl: nil,
            dmcaError: isDmca ? errMsg : nil,
            softError: isDmca ? nil : errMsg
          ))
          return
        }
        cb(nil)
      }.resume()
    }

    // Hedged host race: start vkvideo.ru immediately; if no answer in 1.2s (or fast fail), race vk.com
    final class VkRace {
      var settled = false
      var startedSecond = false
      var finished = 0
      var lastSoft: String?
      var hedgeItem: DispatchWorkItem?
    }
    let race = VkRace()

    stateQueue.async { [weak self] in
      guard let self else { return }

      func launch(_ host: String) {
        fetchHost(host) { res in
          self.stateQueue.async {
            if race.settled { return }
            if let res, (!res.qualities.isEmpty || res.dmcaError != nil) {
              race.settled = true
              race.hedgeItem?.cancel()
              completion(.success(res))
              return
            }
            if let s = res?.softError { race.lastSoft = s }
            race.finished += 1
            if !race.startedSecond {
              race.startedSecond = true
              race.hedgeItem?.cancel()
              launch("https://vk.com")
            } else if race.finished >= 2 {
              race.settled = true
              race.hedgeItem?.cancel()
              completion(.success(ResolveVkOutput(
                qualities: [], previewImageUrl: nil, timelineThumbsRaw: nil, hlsUrl: nil,
                dmcaError: nil, softError: race.lastSoft
              )))
            }
          }
        }
      }

      let hedge = DispatchWorkItem {
        if !race.settled && !race.startedSecond {
          race.startedSecond = true
          launch("https://vk.com")
        }
      }
      race.hedgeItem = hedge
      self.stateQueue.asyncAfter(deadline: .now() + 1.2, execute: hedge)
      launch("https://vkvideo.ru")
    }
  }

  // MARK: - 6. Native ImageIO Batch Poster Dimension Prober (HTTP/2+HTTP/3 Range Burst)

  private func extractPixelWidth(from data: Data) -> Int {
    guard data.count >= 24,
          let src = CGImageSourceCreateWithData(data as CFData, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
          let width = props[kCGImagePropertyPixelWidth] as? Int,
          width > 0
    else {
      return 0
    }
    return width
  }

  func probeImageWidths(urls: [String], completion: @escaping ([String: Int]) -> Void) {
    let unique = Array(Set(urls.filter { !$0.isEmpty }))
    guard !unique.isEmpty else {
      completion([:])
      return
    }

    let group = DispatchGroup()
    let lock = NSLock()
    var widths: [String: Int] = [:]

    func fetchRange(_ urlString: String, endByte: Int, cb: @escaping (Int) -> Void) {
      guard let url = URL(string: urlString) else { cb(0); return }
      var req = URLRequest(url: url, timeoutInterval: 5.0)
      req.setValue("bytes=0-\(endByte)", forHTTPHeaderField: "Range")
      req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")
      session.dataTask(with: req) { [weak self] data, response, error in
        guard let self, error == nil,
              let http = response as? HTTPURLResponse,
              (http.statusCode == 200 || http.statusCode == 206),
              let data
        else { cb(0); return }
        cb(self.extractPixelWidth(from: data))
      }.resume()
    }

    for urlStr in unique {
      group.enter()
      fetchRange(urlStr, endByte: 2047) { w1 in
        if w1 > 0 {
          lock.lock()
          widths[urlStr] = w1
          lock.unlock()
          group.leave()
        } else {
          fetchRange(urlStr, endByte: 65535) { w2 in
            if w2 > 0 {
              lock.lock()
              widths[urlStr] = w2
              lock.unlock()
            }
            group.leave()
          }
        }
      }
    }

    group.notify(queue: DispatchQueue.global(qos: .userInitiated)) {
      completion(widths)
    }
  }

  // MARK: - 7. Shared Native HTTP/2 + HTTP/3 Transport for api.yani.tv

  func fetchYaniJson(path: String, completion: @escaping (Result<String, Error>) -> Void) {
    let cleanPath = path.hasPrefix("/") ? path : "/\(path)"
    guard let url = URL(string: "https://api.yani.tv\(cleanPath)") else {
      completion(.failure(makeError("Некорректный путь YummyAnime API")))
      return
    }
    var req = URLRequest(url: url, timeoutInterval: 10.0)
    req.setValue("application/json", forHTTPHeaderField: "Accept")
    req.setValue("ru", forHTTPHeaderField: "Lang")
    req.setValue(Self.iosSafariUA, forHTTPHeaderField: "User-Agent")

    session.dataTask(with: req) { [weak self] data, response, error in
      guard let self else { return }
      if let error {
        completion(.failure(error))
        return
      }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard status >= 200, status < 300, let data, let text = String(data: data, encoding: .utf8) else {
        completion(.failure(self.makeError("YummyAnime API error: HTTP \(status)")))
        return
      }
      completion(.success(text))
    }.resume()
  }

}

// MARK: - Expo Native Module: LocalHlsServer

/// Loopback-only HTTP server on 127.0.0.1 + Native Swift Stream Resolver Engine:
/// 1. In-memory HLS v7 `.m3u8` manifests (for Aksor fMP4 DASH streams).
/// 2. Native Swift off-JS-thread stream resolvers for Kodik, CVH, Aksor, and VK with HTTP/2 & HTTP/3 preconnect.
public final class LocalHlsServerModule: Module {
  private let queue = DispatchQueue(label: "com.austin.anipocket.localhls")
  private var listener: NWListener?
  private var port: UInt16 = 0
  private var files: [String: Data] = [:]
  private let resolverEngine = NativeStreamResolverEngine()
  private let downloadEngine = OfflineDownloadEngine()
  private let networkMonitor = NativeNetworkMonitor()

  public func definition() -> ModuleDefinition {
    Name("LocalHlsServer")

    Events("onDownloadUpdate", "onNetworkStatusChange")

    OnCreate {
      self.downloadEngine.onDownloadUpdate = { [weak self] payload in
        self?.sendEvent("onDownloadUpdate", payload)
      }
      self.networkMonitor.onChange = { [weak self] status in
        self?.sendEvent("onNetworkStatusChange", status.toDictionary())
      }
      self.networkMonitor.start()
    }

    AsyncFunction("registerManifests") { (entries: [String: String], promise: Promise) in
      self.queue.async {
        for (path, content) in entries {
          let normalized = path.hasPrefix("/") ? path : "/\(path)"
          if let data = content.data(using: .utf8) {
            self.files[normalized] = data
          }
        }
        // Keep memory bounded to recent streams
        if self.files.count > 120 {
          let excess = self.files.count - 80
          for key in self.files.keys.prefix(excess) {
            self.files.removeValue(forKey: key)
          }
        }

        self.ensureServerRunning(promise: promise)
      }
    }

    Function("preconnectHosts") { (origins: [String]) in
      self.resolverEngine.preconnect(origins: origins)
    }

    Function("prewarmCvhNative") { (cvhAnimeId: String) in
      self.resolverEngine.prewarmCvhPlaylist(animeId: cvhAnimeId)
    }

    AsyncFunction("resolveKodikNative") { (inputJson: String, promise: Promise) in
      guard let data = inputJson.data(using: .utf8),
            let input = try? JSONDecoder().decode(ResolveKodikInput.self, from: data)
      else {
        promise.reject("KODIK_IN_ERR", "Invalid Kodik input JSON")
        return
      }
      self.resolverEngine.resolveKodik(input: input) { result in
        switch result {
        case .success(let output):
          if let encoded = try? JSONEncoder().encode(output),
             let jsonStr = String(data: encoded, encoding: .utf8) {
            promise.resolve(jsonStr)
          } else {
            promise.reject("KODIK_OUT_ERR", "Failed to encode Kodik output")
          }
        case .failure(let err):
          promise.reject("KODIK_RESOLVE_ERR", err.localizedDescription)
        }
      }
    }

    AsyncFunction("fetchKodikPreviewNative") { (iframeUrl: String, promise: Promise) in
      self.resolverEngine.fetchKodikPreview(iframeUrl: iframeUrl) { previewUrl in
        promise.resolve(previewUrl ?? "")
      }
    }

    AsyncFunction("resolveCvhNative") { (inputJson: String, promise: Promise) in
      guard let data = inputJson.data(using: .utf8),
            let input = try? JSONDecoder().decode(ResolveCvhInput.self, from: data)
      else {
        promise.reject("CVH_IN_ERR", "Invalid CVH input JSON")
        return
      }
      self.resolverEngine.resolveCvh(input: input) { result in
        switch result {
        case .success(let output):
          if let encoded = try? JSONEncoder().encode(output),
             let jsonStr = String(data: encoded, encoding: .utf8) {
            promise.resolve(jsonStr)
          } else {
            promise.reject("CVH_OUT_ERR", "Failed to encode CVH output")
          }
        case .failure(let err):
          promise.reject("CVH_RESOLVE_ERR", err.localizedDescription)
        }
      }
    }

    AsyncFunction("resolveAksorNative") { (inputJson: String, promise: Promise) in
      guard let data = inputJson.data(using: .utf8),
            let input = try? JSONDecoder().decode(ResolveAksorInput.self, from: data)
      else {
        promise.reject("AKSOR_IN_ERR", "Invalid Aksor input JSON")
        return
      }
      self.resolverEngine.resolveAksor(
        input: input,
        registerManifests: { [weak self] entries, cb in
          self?.storeManifestsAndStartServer(entries: entries, completion: cb)
        },
        completion: { result in
          switch result {
          case .success(let output):
            if let encoded = try? JSONEncoder().encode(output),
               let jsonStr = String(data: encoded, encoding: .utf8) {
              promise.resolve(jsonStr)
            } else {
              promise.reject("AKSOR_OUT_ERR", "Failed to encode Aksor output")
            }
          case .failure(let err):
            promise.reject("AKSOR_RESOLVE_ERR", err.localizedDescription)
          }
        }
      )
    }

    AsyncFunction("resolveAksorQualityNative") { (inputJson: String, promise: Promise) in
      guard let data = inputJson.data(using: .utf8),
            let input = try? JSONDecoder().decode(ResolveAksorQualityInput.self, from: data)
      else {
        promise.reject("AKSOR_Q_IN_ERR", "Invalid Aksor quality input JSON")
        return
      }
      self.resolverEngine.resolveAksorQualityMpd(
        videoId: input.videoId,
        label: input.label,
        mpdUrl: input.mpdUrl,
        registerManifests: { [weak self] entries, cb in
          self?.storeManifestsAndStartServer(entries: entries, completion: cb)
        },
        completion: { result in
          switch result {
          case .success(let localUrl):
            promise.resolve(localUrl)
          case .failure(let err):
            promise.reject("AKSOR_Q_ERR", err.localizedDescription)
          }
        }
      )
    }

    AsyncFunction("resolveVkNative") { (inputJson: String, promise: Promise) in
      guard let data = inputJson.data(using: .utf8),
            let input = try? JSONDecoder().decode(ResolveVkInput.self, from: data)
      else {
        promise.reject("VK_IN_ERR", "Invalid VK input JSON")
        return
      }
      self.resolverEngine.resolveVk(input: input) { result in
        switch result {
        case .success(let output):
          if let encoded = try? JSONEncoder().encode(output),
             let jsonStr = String(data: encoded, encoding: .utf8) {
            promise.resolve(jsonStr)
          } else {
            promise.reject("VK_OUT_ERR", "Failed to encode VK output")
          }
        case .failure(let err):
          promise.reject("VK_RESOLVE_ERR", err.localizedDescription)
        }
      }
    }

    AsyncFunction("probeImageWidthsNative") { (urls: [String], promise: Promise) in
      self.resolverEngine.probeImageWidths(urls: urls) { widths in
        if let encoded = try? JSONEncoder().encode(widths),
           let jsonStr = String(data: encoded, encoding: .utf8) {
          promise.resolve(jsonStr)
        } else {
          promise.resolve("{}")
        }
      }
    }

    AsyncFunction("fetchYaniJsonNative") { (path: String, promise: Promise) in
      self.resolverEngine.fetchYaniJson(path: path) { result in
        switch result {
        case .success(let text):
          promise.resolve(text)
        case .failure(let err):
          promise.reject("YANI_HTTP_ERR", err.localizedDescription)
        }
      }
    }

    Function("clearManifests") {
      self.queue.async {
        self.files.removeAll()
      }
    }

    AsyncFunction("ensureLocalOfflineServerNative") { (promise: Promise) in
      self.queue.async {
        self.ensureServerRunning(promise: promise)
      }
    }

    Function("getNetworkStatusNative") { () -> [String: Any] in
      return self.networkMonitor.currentStatus().toDictionary()
    }

    AsyncFunction("startOfflineDownloadNative") { (inputJson: String, promise: Promise) in
      guard let data = inputJson.data(using: .utf8),
            let input = try? JSONDecoder().decode(StartOfflineDownloadInput.self, from: data)
      else {
        promise.reject("DL_IN_ERR", "Invalid offline download input JSON")
        return
      }
      self.downloadEngine.startDownload(input: input)
      promise.resolve(true)
    }

    Function("pauseOfflineDownloadNative") { (downloadId: String) in
      self.downloadEngine.pauseDownload(downloadId: downloadId)
    }

    Function("cancelOfflineDownloadNative") { (downloadId: String) in
      self.downloadEngine.cancelDownload(downloadId: downloadId)
    }

    Function("deleteOfflineDownloadNative") { (downloadId: String) in
      self.downloadEngine.deleteDownload(downloadId: downloadId)
    }

    Function("deleteAllOfflineDownloadsNative") {
      self.downloadEngine.deleteAllDownloads()
    }

    Function("getOfflineStorageStatsNative") { () -> String in
      let stats = self.downloadEngine.getStorageStats()
      if let data = try? JSONEncoder().encode(stats),
         let str = String(data: data, encoding: .utf8) {
        return str
      }
      return "{\"totalBytes\":0,\"downloadCount\":0,\"completedIds\":[]}"
    }

    Function("resolveCompletedDownloadNative") { (downloadId: String) -> [String: Any]? in
      return self.downloadEngine.resolveCompletedLocalInfo(downloadId: downloadId)
    }

    View(AppleTVDownloadRingView.self) {
      Events("onMenuAction")

      Prop("progress") { (view, value: Double) in
        view.setProgress(value)
      }

      Prop("indeterminate") { (view, value: Bool) in
        view.setIndeterminate(value)
      }

      Prop("tintColor") { (view, color: UIColor?) in
        view.setAccentColor(color)
      }

      Prop("ringSize") { (view, size: Double?) in
        view.setRingSize(size)
      }

      Prop("menuTitle") { (view, title: String) in
        view.setMenuTitle(title)
      }
    }

    View(AppleTVContextMenuView.self) {
      Events("onTap", "onMenuAction")

      Prop("cornerRadius") { (view, value: Double?) in
        view.cornerRadius = CGFloat(value ?? 12.0)
      }

      Prop("hasOpen") { (view, value: Bool) in
        view.hasOpen = value
      }

      Prop("hasSelectList") { (view, value: Bool) in
        view.hasSelectList = value
      }

      Prop("currentListId") { (view, value: Int?) in
        view.currentListId = value ?? -1
      }

      Prop("hasToggleWatchlist") { (view, value: Bool) in
        view.hasToggleWatchlist = value
      }

      Prop("isInWatchlist") { (view, value: Bool) in
        view.isInWatchlist = value
      }

      Prop("hasToggleFav") { (view, value: Bool) in
        view.hasToggleFav = value
      }

      Prop("isFav") { (view, value: Bool) in
        view.isFav = value
      }

      Prop("hasRemoveFromLibrary") { (view, value: Bool) in
        view.hasRemoveFromLibrary = value
      }
    }

    OnDestroy {
      self.networkMonitor.stop()
      self.downloadEngine.onDownloadUpdate = nil
      self.queue.async {
        self.listener?.cancel()
        self.listener = nil
        self.port = 0
        self.files.removeAll()
      }
    }
  }

  private func storeManifestsAndStartServer(
    entries: [String: String],
    completion: @escaping (Result<String, Error>) -> Void
  ) {
    self.queue.async {
      for (path, content) in entries {
        let normalized = path.hasPrefix("/") ? path : "/\(path)"
        if let data = content.data(using: .utf8) {
          self.files[normalized] = data
        }
      }
      if self.files.count > 120 {
        let excess = self.files.count - 80
        for key in self.files.keys.prefix(excess) {
          self.files.removeValue(forKey: key)
        }
      }
      if let listener = self.listener, listener.state == .ready, self.port > 0 {
        completion(.success("http://127.0.0.1:\(self.port)"))
        return
      }
      self.startServer { result in
        switch result {
        case .success(let boundPort):
          completion(.success("http://127.0.0.1:\(boundPort)"))
        case .failure(let error):
          completion(.failure(error))
        }
      }
    }
  }

  private func ensureServerRunning(promise: Promise) {
    if let listener = self.listener, listener.state == .ready, self.port > 0 {
      promise.resolve("http://127.0.0.1:\(self.port)")
      return
    }

    self.startServer { result in
      switch result {
      case .success(let boundPort):
        promise.resolve("http://127.0.0.1:\(boundPort)")
      case .failure(let error):
        promise.reject("LOCAL_HLS_ERR", error.localizedDescription)
      }
    }
  }

  private func startServer(completion: @escaping (Result<UInt16, Error>) -> Void) {
    do {
      let params = NWParameters.tcp
      params.requiredInterfaceType = .loopback
      let newListener = try NWListener(using: params, on: .any)
      var resolved = false

      newListener.stateUpdateHandler = { [weak self] state in
        guard let self else { return }
        switch state {
        case .ready:
          if let assignedPort = newListener.port?.rawValue {
            self.port = assignedPort
            if !resolved {
              resolved = true
              completion(.success(assignedPort))
            }
          }
        case .failed(let err):
          newListener.cancel()
          self.listener = nil
          self.port = 0
          if !resolved {
            resolved = true
            completion(.failure(err))
          }
        default:
          break
        }
      }

      newListener.newConnectionHandler = { [weak self] connection in
        self?.handleConnection(connection)
      }

      self.listener = newListener
      newListener.start(queue: self.queue)
    } catch {
      completion(.failure(error))
    }
  }

  private func handleConnection(_ connection: NWConnection) {
    connection.start(queue: self.queue)
    receiveHttpRequest(on: connection, buffer: Data())
  }

  private func receiveHttpRequest(on connection: NWConnection, buffer: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, isComplete, error in
      guard let self, error == nil else {
        connection.cancel()
        return
      }
      var acc = buffer
      if let data {
        acc.append(data)
      }

      let delimiter = Data("\r\n\r\n".utf8)
      if acc.range(of: delimiter) == nil && !isComplete && acc.count < 32768 {
        self.receiveHttpRequest(on: connection, buffer: acc)
        return
      }

      guard let request = String(data: acc, encoding: .utf8), !request.isEmpty else {
        connection.cancel()
        return
      }

      self.dispatchHttpRequest(request, on: connection)
    }
  }

  private func dispatchHttpRequest(_ request: String, on connection: NWConnection) {
    let lines = request.components(separatedBy: "\r\n")
    guard let firstLine = lines.first else {
      connection.cancel()
      return
    }
    let parts = firstLine.split(separator: " ")
    let method = parts.count > 0 ? String(parts[0]) : "GET"
    let rawPath = parts.count > 1 ? String(parts[1]) : "/"
    let cleanPath = rawPath.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rawPath

    var headers: [String: String] = [:]
    for line in lines.dropFirst() {
      if line.isEmpty { break }
      if let colon = line.firstIndex(of: ":") {
        let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
        let val = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        headers[key] = val
      }
    }

    // Offline downloaded HLS & media files (/offline/<downloadId>/<filename>)
    if cleanPath.hasPrefix("/offline/") {
      let rel = String(cleanPath.dropFirst("/offline/".count))
      let comps = rel.split(separator: "/", maxSplits: 1).map(String.init)
      if comps.count == 2,
         let fileUrl = self.downloadEngine.fileURLForLocalServe(downloadId: comps[0], fileName: comps[1]) {
        self.serveLocalFile(fileUrl, method: method, requestHeaders: headers, on: connection)
        return
      }
      self.sendHttpResponse(
        on: connection,
        status: 404,
        method: method,
        contentType: "text/plain",
        extraHeaders: [:],
        body: Data()
      )
      return
    }

    // Static in-memory HLS manifests (Aksor DASH -> HLS)
    if let payload = self.files[cleanPath] {
      self.sendHttpResponse(
        on: connection,
        status: 200,
        method: method,
        contentType: "application/vnd.apple.mpegurl; charset=utf-8",
        extraHeaders: [:],
        body: payload
      )
    } else {
      self.sendHttpResponse(
        on: connection,
        status: 404,
        method: method,
        contentType: "text/plain",
        extraHeaders: [:],
        body: Data()
      )
    }
  }

  private func mimeTypeForOfflineFile(_ url: URL) -> String {
    switch url.pathExtension.lowercased() {
    case "m3u8": return "application/vnd.apple.mpegurl; charset=utf-8"
    case "ts": return "video/mp2t"
    case "mp4", "m4s", "fmp4", "cmfv": return "video/mp4"
    case "m4a", "cmfa": return "audio/mp4"
    case "aac": return "audio/aac"
    case "jpg", "jpeg": return "image/jpeg"
    case "png": return "image/png"
    default: return "application/octet-stream"
    }
  }

  private func serveLocalFile(
    _ fileUrl: URL,
    method: String,
    requestHeaders: [String: String],
    on connection: NWConnection
  ) {
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileUrl.path),
          let sizeNum = attrs[.size] as? NSNumber
    else {
      sendHttpResponse(on: connection, status: 404, method: method, contentType: "text/plain", extraHeaders: [:], body: Data())
      return
    }

    let fileSize = sizeNum.int64Value
    let mime = mimeTypeForOfflineFile(fileUrl)

    if let rangeHeader = requestHeaders["range"], rangeHeader.lowercased().hasPrefix("bytes=") {
      let spec = rangeHeader.dropFirst(6).split(separator: ",", maxSplits: 1).first.map(String.init) ?? ""
      let bounds = spec.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
      var start: Int64 = 0
      var end: Int64 = max(0, fileSize - 1)
      if bounds.count == 2 {
        if bounds[0].isEmpty, let suffix = Int64(bounds[1]) {
          start = max(0, fileSize - suffix)
        } else {
          start = Int64(bounds[0]) ?? 0
          if !bounds[1].isEmpty, let explicitEnd = Int64(bounds[1]) {
            end = min(fileSize - 1, explicitEnd)
          }
        }
      }
      if start > end || start >= fileSize {
        sendHttpResponse(
          on: connection,
          status: 416,
          method: method,
          contentType: "text/plain",
          extraHeaders: ["Content-Range": "bytes */\(fileSize)"],
          body: Data()
        )
        return
      }
      let length = Int(end - start + 1)
      var body = Data()
      if method != "HEAD", let handle = try? FileHandle(forReadingFrom: fileUrl) {
        try? handle.seek(toOffset: UInt64(start))
        body = (try? handle.read(upToCount: length)) ?? Data()
        try? handle.close()
      }
      sendHttpResponse(
        on: connection,
        status: 206,
        method: method,
        contentType: mime,
        extraHeaders: [
          "Accept-Ranges": "bytes",
          "Content-Range": "bytes \(start)-\(end)/\(fileSize)",
          "Content-Length": "\(length)",
        ],
        body: body
      )
      return
    }

    let body = method == "HEAD" ? Data() : ((try? Data(contentsOf: fileUrl, options: .mappedIfSafe)) ?? Data())
    sendHttpResponse(
      on: connection,
      status: 200,
      method: method,
      contentType: mime,
      extraHeaders: [
        "Accept-Ranges": "bytes",
        "Content-Length": "\(fileSize)",
      ],
      body: body
    )
  }

  private func httpReasonPhrase(for status: Int) -> String {
    switch status {
    case 200: return "OK"
    case 206: return "Partial Content"
    case 400: return "Bad Request"
    case 401: return "Unauthorized"
    case 403: return "Forbidden"
    case 404: return "Not Found"
    case 410: return "Gone"
    case 500: return "Internal Server Error"
    case 502: return "Bad Gateway"
    default:  return "Status"
    }
  }

  private func sendHttpResponse(
    on connection: NWConnection,
    status: Int,
    method: String,
    contentType: String,
    extraHeaders: [String: String],
    body: Data
  ) {
    let hasCustomContentLength = extraHeaders.keys.contains { $0.lowercased() == "content-length" }
    var header =
      "HTTP/1.1 \(status) \(httpReasonPhrase(for: status))\r\n" +
      "Content-Type: \(contentType)\r\n"
    if !hasCustomContentLength {
      header += "Content-Length: \(body.count)\r\n"
    }
    header +=
      "Cache-Control: no-cache\r\n" +
      "Connection: close\r\n"

    for (k, v) in extraHeaders {
      header += "\(k): \(v)\r\n"
    }
    header += "\r\n"

    var full = Data(header.utf8)
    if method != "HEAD" {
      full.append(body)
    }

    connection.send(content: full, completion: .contentProcessed { _ in
      connection.cancel()
    })
  }
}
