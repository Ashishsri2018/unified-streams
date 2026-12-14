import { SubtitleTrack, filterSubtitleTracks } from './subtitles.js';
import { DrmInfo } from '../core/drm.js';
import { inferResolution, inferSizeBytes, inferSourceQualityTags, type SourceQualityTag } from '../core/streamQuality.js';

export { inferResolution, inferSizeBytes, inferSourceQualityTags, type SourceQualityTag };

export const SOURCE_QUALITY_OPTIONS = ['cam', 'hdtc', 'hdts', 'ts', 'telesync', 'hdcam', 'camrip', 'workprint', 'wp'] as const;

export const SOURCE_QUALITY_LABELS: Record<SourceQualityTag, string> = {
  cam: 'CAM',
  hdtc: 'HDTC',
  hdts: 'HDTS',
  ts: 'TS / Telesync',
  telesync: 'Telesync',
  hdcam: 'HDCAM',
  camrip: 'CAMRip',
  workprint: 'Workprint',
  wp: 'WP',
};

export interface StremioStream {
  url?: string;
  externalUrl?: string;
  infoHash?: string;
  fileIdx?: number;
  name?: string;
  title?: string;
  description?: string;
  behaviorHints?: {
    bingeGroup?: string;
    proxyHeaders?: {
      request?: Record<string, string>;
      response?: Record<string, string>;
    };
    notWebReady?: boolean;
    [key: string]: unknown;
  };
  subtitles?: SubtitleTrack[];
  size?: number;
  quality?: string;
  /** Full provider DRM object; passed through unchanged for DRM-capable clients. */
  drm?: DrmInfo;
  [key: string]: unknown;
}

export const STREAM_SORT_OPTIONS = [
  'default',
  'resolution-desc',
  'resolution-asc',
  'size-desc',
  'size-asc',
] as const;

export type StreamSort = (typeof STREAM_SORT_OPTIONS)[number];

export const DEFAULT_STREAM_SORT: StreamSort = 'default';

export const STREAM_SORT_LABELS: Record<StreamSort, string> = {
  default: 'Default (best match)',
  'resolution-desc': 'Resolution: high to low',
  'resolution-asc': 'Resolution: low to high',
  'size-desc': 'File size: large to small',
  'size-asc': 'File size: small to large',
};

export interface StreamFilterConfig {
  minRes: number | null;
  maxRes: number | null;
  includeUnknownRes: boolean;
  maxSizeGB: number | null;
  includeUnknownSize: boolean;
  /** Source-quality tags to hide (e.g. CAM/HDTC). Empty keeps everything. */
  excludeQualities?: SourceQualityTag[];
  subtitleMode: 'all' | 'none' | 'languages';
  subtitleLangs: string[];
  includeUnknownSubtitleLang: boolean;
  /** Optional for callers that predate user-selectable ordering. */
  sortBy?: StreamSort;
}

export type StreamFilterReasonCode =
  | 'resolution-unknown'
  | 'resolution-below-min'
  | 'resolution-above-max'
  | 'size-unknown'
  | 'size-above-max'
  | 'quality-excluded';

export interface StreamFilterRejection {
  code: StreamFilterReasonCode;
  /** The rejected value when it can be shown to the user. */
  value?: string;
}

export interface StreamFilterEvaluation {
  stream: StremioStream | null;
  /** First rejection, kept for callers that only need a single reason. */
  rejection: StreamFilterRejection | null;
  rejections: StreamFilterRejection[];
}

function formatResolution(value: number): string {
  if (value >= 4320) return '8K';
  if (value === 2160) return '4K';
  return `${value}p`;
}

export function evaluateStreamFilter(
  stream: StremioStream,
  config: StreamFilterConfig,
): StreamFilterEvaluation {
  const rejections: StreamFilterRejection[] = [];

  // 1. Resolution Filter
  const hasResFilter = config.minRes !== null || config.maxRes !== null;
  if (hasResFilter) {
    const res = inferResolution(stream);
    if (res === null) {
      if (!config.includeUnknownRes) {
        rejections.push({ code: 'resolution-unknown' });
      }
    } else {
      if (config.minRes !== null && res < config.minRes) {
        rejections.push({ code: 'resolution-below-min', value: formatResolution(res) });
      }
      if (config.maxRes !== null && res > config.maxRes) {
        rejections.push({ code: 'resolution-above-max', value: formatResolution(res) });
      }
    }
  }

  // 2. File Size Filter
  if (config.maxSizeGB !== null) {
    const sizeBytes = inferSizeBytes(stream);
    if (sizeBytes === null) {
      if (!config.includeUnknownSize) {
        rejections.push({ code: 'size-unknown' });
      }
    } else {
      const maxBytes = config.maxSizeGB * 1024 * 1024 * 1024;
      if (sizeBytes > maxBytes) {
        rejections.push({ code: 'size-above-max' });
      }
    }
  }

  // 3. Source-quality filter (CAM/HDTC/TS/... tags in the stream text)
  if (config.excludeQualities && config.excludeQualities.length > 0) {
    const tags = inferSourceQualityTags(stream);
    const matched = tags.filter((tag) => config.excludeQualities!.includes(tag));
    if (matched.length > 0) {
      rejections.push({
        code: 'quality-excluded',
        value: matched.map((tag) => SOURCE_QUALITY_LABELS[tag]).join(', '),
      });
    }
  }

  if (rejections.length > 0) {
    return { stream: null, rejection: rejections[0], rejections };
  }

  // 4. Subtitle Tracks Filter (Streams are NEVER dropped because of subtitles)
  if (stream.subtitles && stream.subtitles.length > 0 && config.subtitleMode !== 'all') {
    const filteredTracks = filterSubtitleTracks(
      stream.subtitles,
      config.subtitleMode,
      config.subtitleLangs,
      config.includeUnknownSubtitleLang,
    );
    const copy = { ...stream };
    if (filteredTracks && filteredTracks.length > 0) {
      copy.subtitles = filteredTracks;
    } else {
      delete copy.subtitles;
    }
    return { stream: copy, rejection: null, rejections: [] };
  }

  // Inline subtitles belong to the stream object and are passed through as-is.
  return { stream, rejection: null, rejections: [] };
}

export function filterStream(stream: StremioStream, config: StreamFilterConfig): StremioStream | null {
  return evaluateStreamFilter(stream, config).stream;
}
