import { registerLocalHlsManifests } from '../../modules/local-hls-server';

interface MpdSegment {
  url: string;
  durationSec: number;
}

interface ParsedAdaptation {
  contentType: 'video' | 'audio';
  id: string;
  codecs: string;
  bandwidth: number;
  width?: number;
  height?: number;
  frameRate?: number;
  initUrl: string;
  segments: MpdSegment[];
  targetDuration: number;
}

function getAttr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}=["']([^"']+)["']`).exec(tag);
  return m?.[1];
}

function parseFrameRate(raw?: string): number | undefined {
  if (!raw) return undefined;
  const slash = raw.indexOf('/');
  if (slash >= 0) {
    const num = parseFloat(raw.slice(0, slash));
    const den = parseFloat(raw.slice(slash + 1));
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      const fps = num / den;
      if (fps > 0 && fps <= 240) return fps;
    }
    return undefined;
  }
  const n = parseFloat(raw);
  return Number.isFinite(n) && n > 0 && n <= 240 ? n : undefined;
}

function parseIsoDurationSec(raw?: string): number {
  if (!raw) return 0;
  const m = /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(
    raw.trim(),
  );
  if (!m) return 0;
  const h = parseFloat(m[1] ?? '0');
  const min = parseFloat(m[2] ?? '0');
  const sec = parseFloat(m[3] ?? '0');
  return h * 3600 + min * 60 + sec;
}

function resolveTemplate(
  template: string,
  repId: string,
  number?: number,
  time?: number,
): string {
  let out = template.replace(/\$RepresentationID\$/g, repId);
  if (number !== undefined) {
    out = out.replace(/\$Number(?:%0(\d+)d)?\$/g, (_, widthStr?: string) => {
      const n = String(number);
      if (!widthStr) return n;
      const w = parseInt(widthStr, 10);
      return n.padStart(w, '0');
    });
  }
  if (time !== undefined) {
    out = out.replace(/\$Time(?:%0(\d+)d)?\$/g, (_, widthStr?: string) => {
      const n = String(time);
      if (!widthStr) return n;
      const w = parseInt(widthStr, 10);
      return n.padStart(w, '0');
    });
  }
  return out;
}

function joinUrl(baseDir: string, rel: string): string {
  const clean = rel.trim();
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith('//')) return `https:${clean}`;
  if (clean.startsWith('/')) {
    const originMatch = /^(https?:\/\/[^/]+)/i.exec(baseDir);
    return originMatch ? `${originMatch[1]}${clean}` : `${baseDir}${clean.replace(/^\/+/, '')}`;
  }
  return `${baseDir}${clean.replace(/^\.\//, '')}`;
}

function extractBaseUrl(xmlBlock: string, fallbackBase: string): string {
  const m = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(xmlBlock);
  if (!m?.[1]) return fallbackBase;
  const joined = joinUrl(fallbackBase, m[1]);
  return joined.endsWith('/') ? joined : `${joined}/`;
}

function pickBestRepresentationTag(block: string): string | null {
  const matches = block.match(/<Representation\b[^>]*>/g);
  if (!matches || matches.length === 0) return null;
  if (matches.length === 1) return matches[0];

  // Prefer highest resolution, then highest bandwidth (and H.264/AAC for native Apple AVPlayer)
  let best = matches[0];
  let bestScore = -1;
  for (const tag of matches) {
    const codecs = (getAttr(tag, 'codecs') ?? '').toLowerCase();
    const isAppleNative =
      !codecs || codecs.startsWith('avc1') || codecs.startsWith('hvc1') || codecs.startsWith('mp4a');
    const h = parseInt(getAttr(tag, 'height') ?? '0', 10);
    const bw = parseInt(getAttr(tag, 'bandwidth') ?? '0', 10);
    const score = (isAppleNative ? 1_000_000_000 : 0) + h * 100_000 + Math.min(bw, 99_999);
    if (score > bestScore) {
      bestScore = score;
      best = tag;
    }
  }
  return best;
}

function parseAdaptationSet(
  block: string,
  baseDir: string,
  mpdDurationSec: number,
): ParsedAdaptation | null {
  const openTagMatch = /<AdaptationSet\b[^>]*>/.exec(block);
  if (!openTagMatch) return null;
  const openTag = openTagMatch[0];

  const repTag = pickBestRepresentationTag(block);
  if (!repTag) return null;

  const mime = getAttr(repTag, 'mimeType') || getAttr(openTag, 'mimeType') || '';
  const contentTypeAttr = getAttr(openTag, 'contentType') || '';
  const isVideo = contentTypeAttr === 'video' || mime.startsWith('video/');
  const isAudio = contentTypeAttr === 'audio' || mime.startsWith('audio/');
  if (!isVideo && !isAudio) return null;

  const segTmplMatch = /<SegmentTemplate\b[^>]*>/.exec(block);
  if (!segTmplMatch) return null;
  const segTag = segTmplMatch[0];

  const effectiveBase = extractBaseUrl(block, baseDir);
  const repId = getAttr(repTag, 'id') ?? '0';
  const timescale = Math.max(1, parseInt(getAttr(segTag, 'timescale') ?? '1', 10));
  const startNumber = parseInt(getAttr(segTag, 'startNumber') ?? '1', 10);
  const initTpl = getAttr(segTag, 'initialization');
  const mediaTpl = getAttr(segTag, 'media');
  if (!initTpl || !mediaTpl) return null;

  const initUrl = joinUrl(effectiveBase, resolveTemplate(initTpl, repId));
  const segments: MpdSegment[] = [];
  let maxDur = 1;
  let segNumber = startNumber;
  let currentTime = 0;

  // 1. <SegmentTimeline><S .../> or <S ...></S></SegmentTimeline>
  const sRegex = /<S\b([^>]*?)(?:\/>|><\/S>)/g;
  let sm: RegExpExecArray | null;
  while ((sm = sRegex.exec(block)) !== null) {
    const attrs = sm[1];
    const tAttr = getAttr(attrs, 't');
    if (tAttr !== undefined) {
      const parsedT = parseInt(tAttr, 10);
      if (Number.isFinite(parsedT)) currentTime = parsedT;
    }
    const d = parseInt(getAttr(attrs, 'd') ?? '0', 10);
    if (d <= 0) continue;
    const r = parseInt(getAttr(attrs, 'r') ?? '0', 10);
    const repeatCount = r >= 0 ? r + 1 : 1;
    const durSec = d / timescale;
    if (durSec > maxDur) maxDur = durSec;

    for (let i = 0; i < repeatCount; i++) {
      segments.push({
        url: joinUrl(effectiveBase, resolveTemplate(mediaTpl, repId, segNumber, currentTime)),
        durationSec: durSec,
      });
      segNumber += 1;
      currentTime += d;
    }
  }

  // 2. Fallback: constant-duration <SegmentTemplate duration="..." /> without <SegmentTimeline>
  if (segments.length === 0) {
    const fixedDur = parseInt(getAttr(segTag, 'duration') ?? '0', 10);
    if (fixedDur > 0 && mpdDurationSec > 0) {
      const segDurSec = fixedDur / timescale;
      const totalCount = Math.ceil(mpdDurationSec / segDurSec);
      maxDur = segDurSec;
      for (let i = 0; i < totalCount; i++) {
        const remaining = mpdDurationSec - i * segDurSec;
        const durSec = i === totalCount - 1 && remaining > 0 ? remaining : segDurSec;
        segments.push({
          url: joinUrl(effectiveBase, resolveTemplate(mediaTpl, repId, startNumber + i)),
          durationSec: durSec,
        });
      }
    }
  }

  if (segments.length === 0) return null;

  return {
    contentType: isVideo ? 'video' : 'audio',
    id: repId,
    codecs: getAttr(repTag, 'codecs') ?? (isVideo ? 'avc1.640028' : 'mp4a.40.2'),
    bandwidth: parseInt(getAttr(repTag, 'bandwidth') ?? (isVideo ? '4000000' : '192000'), 10),
    width: getAttr(repTag, 'width') ? parseInt(getAttr(repTag, 'width')!, 10) : undefined,
    height: getAttr(repTag, 'height') ? parseInt(getAttr(repTag, 'height')!, 10) : undefined,
    frameRate: parseFrameRate(getAttr(repTag, 'frameRate') || getAttr(openTag, 'frameRate')),
    initUrl,
    segments,
    targetDuration: Math.max(1, Math.ceil(maxDur)),
  };
}

function buildMediaPlaylist(adaptation: ParsedAdaptation): string {
  const lines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${adaptation.targetDuration}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    `#EXT-X-MAP:URI="${adaptation.initUrl}"`,
  ];

  for (const seg of adaptation.segments) {
    lines.push(`#EXTINF:${seg.durationSec.toFixed(6)},`);
    lines.push(seg.url);
  }

  lines.push('#EXT-X-ENDLIST');
  return `${lines.join('\n')}\n`;
}

/**
 * Converts an Aksor fMP4 MPEG-DASH `.mpd` (H.264 `avc1` + AAC `mp4a.40.2`) into
 * a standards-compliant HLS v7 fMP4 master + media playlist served from the local
 * iOS loopback server (`127.0.0.1`) so Apple's native `AVPlayer` plays it in hardware
 * at full 1080p/4K with zero transcoding.
 */
export async function convertAksorMpdToLocalHls(
  streamKey: string,
  mpdUrl: string,
  mpdXml: string,
): Promise<string | null> {
  const lastSlash = mpdUrl.lastIndexOf('/');
  const fallbackBaseDir = lastSlash >= 0 ? mpdUrl.slice(0, lastSlash + 1) : `${mpdUrl}/`;

  const mpdOpen = /<MPD\b[^>]*>/i.exec(mpdXml)?.[0] ?? '';
  const mpdDurationSec = parseIsoDurationSec(getAttr(mpdOpen, 'mediaPresentationDuration'));

  // Extract MPD-level <BaseURL> if present before the first <AdaptationSet>
  const preAdapt = mpdXml.split(/<AdaptationSet\b/i)[0] ?? '';
  const rootBaseDir = extractBaseUrl(preAdapt, fallbackBaseDir);

  const blocks = mpdXml.match(/<AdaptationSet\b[\s\S]*?<\/AdaptationSet>/g) ?? [];
  let video: ParsedAdaptation | null = null;
  let audio: ParsedAdaptation | null = null;

  for (const block of blocks) {
    const parsed = parseAdaptationSet(block, rootBaseDir, mpdDurationSec);
    if (!parsed) continue;
    if (parsed.contentType === 'video' && !video) video = parsed;
    if (parsed.contentType === 'audio' && !audio) audio = parsed;
  }

  if (!video) return null;

  const safeKey = streamKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  const videoPath = `/aksor/${safeKey}/video.m3u8`;
  const audioPath = `/aksor/${safeKey}/audio.m3u8`;
  const masterPath = `/aksor/${safeKey}/master.m3u8`;

  const entries: Record<string, string> = {
    [videoPath]: buildMediaPlaylist(video),
  };

  const masterLines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];

  const codecs = audio ? `${video.codecs},${audio.codecs}` : video.codecs;
  if (audio) {
    entries[audioPath] = buildMediaPlaylist(audio);
    masterLines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="${audioPath}"`,
    );
  }

  const resPart = video.width && video.height ? `,RESOLUTION=${video.width}x${video.height}` : '';
  const fpsPart = video.frameRate ? `,FRAME-RATE=${video.frameRate.toFixed(3)}` : '';
  const audioPart = audio ? ',AUDIO="audio"' : '';
  masterLines.push(
    `#EXT-X-STREAM-INF:BANDWIDTH=${video.bandwidth + (audio?.bandwidth ?? 0)},CODECS="${codecs}"${resPart}${fpsPart}${audioPart}`,
  );
  masterLines.push(videoPath);

  entries[masterPath] = `${masterLines.join('\n')}\n`;

  const baseUrl = await registerLocalHlsManifests(entries);
  if (!baseUrl) return null;
  return `${baseUrl}${masterPath}`;
}
