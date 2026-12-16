import {
  StremioStream,
  StreamFilterConfig,
  StreamFilterReasonCode,
  StreamSort,
  evaluateStreamFilter,
  inferResolution,
  inferSizeBytes,
} from './filters.js';
import {
  isBlockerUrl,
  isArchiveUrl,
  isExternalUrl,
  canonicalizeStreamKey,
  extractMagnetInfoHash,
} from './classifier.js';
import { normalizeDrm } from '../core/drm.js';
import { streamMatchesEpisode } from '../core/episodeMatch.js';
import { getContainerRank } from '../core/streamQuality.js';
import {
  rewriteManifestStreamUrl,
  rewriteForcedProxyStreamUrl,
  type ManifestProxyMergeOptions,
} from './manifestProxy.js';

export interface FleetStreamsInput {
  fleet: string;
  streams: StremioStream[];
}

export interface FilteredReasonSummary {
  code: StreamFilterReasonCode;
  count: number;
  values: string[];
}

export interface FilteredFleetSummary {
  fleet: string;
  count: number;
  reasons: FilteredReasonSummary[];
}

export interface MergeResult {
  streams: StremioStream[];
  filteredByFleet: FilteredFleetSummary[];
}

const FILTER_REASON_ORDER: StreamFilterReasonCode[] = [
  'size-above-max',
  'size-unknown',
  'resolution-above-max',
  'resolution-below-min',
  'resolution-unknown',
  'quality-excluded',
];

interface MutableReasonSummary {
  code: StreamFilterReasonCode;
  count: number;
  values: Set<string>;
}

interface MutableFleetSummary {
  count: number;
  reasons: Map<StreamFilterReasonCode, MutableReasonSummary>;
}

// When the same stream URL is returned by more than one fleet, dedupe keeps the
// first survivor after sorting (best resolution/container first, then fleet
// priority: Nuvio > Vega > SA7).
const FLEET_PRIORITY: Record<string, number> = { nuvio: 0, vega: 1, sa7: 2 };

function fleetPriority(fleet: string): number {
  return FLEET_PRIORITY[fleet] ?? 3;
}

// Vidlink/Haylox MP4s on this host return HTTP 428 for browser-style UAs
// (`Mozilla/5.0 ...`) and 200/206 for non-browser UAs. The provider emits no
// headers, so fill in a non-browser UA at the gateway when none is present.
// Keep this host-scoped: many CDNs require a browser UA.
const UA_SENSITIVE_HOSTS = new Set(['bcdn.hakunaymatata.com']);
const NON_BROWSER_USER_AGENT = 'okhttp/4.12.0';

function hasUserAgentHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((name) => name.toLowerCase() === 'user-agent');
}

function applyUaSensitiveHeaders(
  primaryUrl: string,
  behaviorHints: NonNullable<StremioStream['behaviorHints']>,
): NonNullable<StremioStream['behaviorHints']> {
  let host: string;
  try {
    host = new URL(primaryUrl).hostname.toLowerCase();
  } catch {
    return behaviorHints;
  }
  if (!UA_SENSITIVE_HOSTS.has(host)) return behaviorHints;

  const proxyHeaders = behaviorHints.proxyHeaders;
  const existing = proxyHeaders?.request;
  const request: Record<string, string> =
    existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  if (hasUserAgentHeader(request)) return behaviorHints;

  return {
    ...behaviorHints,
    proxyHeaders: {
      ...(proxyHeaders ?? {}),
      request: { ...request, 'User-Agent': NON_BROWSER_USER_AGENT },
    },
    notWebReady: true,
  };
}

function normalizeStreamItem(stream: StremioStream, fleet: string): StremioStream | null {
  const primaryUrl = stream.url || stream.externalUrl;
  if (!primaryUrl && !stream.infoHash) return null;

  if (primaryUrl && isBlockerUrl(primaryUrl)) {
    return null; // Drop known blocker links
  }

  // Prefix bingeGroup
  const prevGroup = stream.behaviorHints?.bingeGroup;
  const bingeGroup = prevGroup ? `${fleet}:${prevGroup}` : `${fleet}:auto`;
  const behaviorHints = {
    ...stream.behaviorHints,
    bingeGroup,
  };

  const isArchive = Boolean(primaryUrl && isArchiveUrl(primaryUrl));
  const isExternal = Boolean(stream.externalUrl || (primaryUrl && isExternalUrl(primaryUrl)));

  let name = stream.name;
  if (isArchive) {
    if (!name || !name.startsWith('🔲')) {
      name = name ? `🔲 ${name}` : '🔲 Archive';
    }
  }

  // Keep the full DRM object on every stream type; clients decide whether it applies.
  const drm = normalizeDrm(stream.drm);

  let title = stream.title;
  if (isExternal) {
    if (!title || !title.startsWith('🖥️')) {
      const fallback = isArchive ? 'Archive' : 'External Link';
      title = title ? `🖥️ ${title}` : `🖥️ ${fallback}`;
    }
    const restHints = { ...behaviorHints };
    delete restHints.proxyHeaders;
    delete restHints.notWebReady;
    // Keep provider-attached metadata (infoHash, fileIdx, size, quality,
    // subtitles, ...) so filters and clients still see it on external links.
    const externalStream: StremioStream = {
      ...stream,
      name,
      title,
      externalUrl: primaryUrl,
      behaviorHints: restHints,
    };
    delete externalStream.url;
    if (drm) externalStream.drm = drm;
    else delete externalStream.drm;
    return externalStream;
  }

  if (title && title.startsWith('🖥️ ')) {
    title = title.slice(3).trim();
  }

  const directHints = primaryUrl ? applyUaSensitiveHeaders(primaryUrl, behaviorHints) : behaviorHints;

  // 📠 marks links that only play when the client sends provider headers
  // (or the gateway proxy supplies them server-side).
  const requestHeaders = directHints.proxyHeaders?.request;
  const needsHeaders = Boolean(
    requestHeaders &&
      typeof requestHeaders === 'object' &&
      !Array.isArray(requestHeaders) &&
      Object.keys(requestHeaders).length > 0,
  );
  if (needsHeaders && !(name || '').startsWith('📠')) {
    name = name ? `📠 ${name}` : '📠 Stream';
  }

  const cleanStream: StremioStream = {
    ...stream,
    name,
    title,
    url: primaryUrl,
    behaviorHints: directHints,
  };
  if (drm) cleanStream.drm = drm;
  else delete cleanStream.drm;
  delete cleanStream.externalUrl;
  return cleanStream;
}

function compareOptionalNumber(a: number | null, b: number | null, direction: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction * (a - b);
}

function sortStreams(streams: StremioStream[], sortBy: StreamSort | undefined): StremioStream[] {
  if (!sortBy || sortBy === 'default' || streams.length < 2) return streams;
  const byResolution = sortBy === 'resolution-desc' || sortBy === 'resolution-asc';
  const direction = sortBy.endsWith('asc') ? 1 : -1;
  return [...streams].sort((a, b) =>
    compareOptionalNumber(
      byResolution ? inferResolution(a) : inferSizeBytes(a),
      byResolution ? inferResolution(b) : inferSizeBytes(b),
      direction,
    ),
  );
}

function getStreamDedupeKey(stream: StremioStream): string {
  const url = stream.url || stream.externalUrl;
  const fileIdx = stream.fileIdx ?? 0;
  // Magnets and infoHash-only streams describe the same torrent: use one scheme
  // so they dedupe, including which file inside a multi-file torrent.
  const magnetHash = url ? extractMagnetInfoHash(url) : null;
  if (magnetHash) return `infohash:${magnetHash}:${fileIdx}`;
  // Non-magnet URLs still key by URL: debrid/CDN links identify the file.
  if (url) return canonicalizeStreamKey(url);
  const infoHash = stream.infoHash?.trim().toLowerCase();
  if (infoHash) return `infohash:${infoHash}:${fileIdx}`;
  return '';
}

export interface EpisodeContext {
  season: number;
  episode: number;
}

export function mergeAndFilterStreams(
  fleetInputs: FleetStreamsInput[],
  filterConfig: StreamFilterConfig,
  maxStreams = 1000,
  manifestProxy?: ManifestProxyMergeOptions,
  episode?: EpisodeContext,
): StremioStream[] {
  return mergeAndFilterStreamsWithReport(fleetInputs, filterConfig, maxStreams, manifestProxy, episode).streams;
}

export function mergeAndFilterStreamsWithReport(
  fleetInputs: FleetStreamsInput[],
  filterConfig: StreamFilterConfig,
  maxStreams = 1000,
  manifestProxy?: ManifestProxyMergeOptions,
  episode?: EpisodeContext,
): MergeResult {
  const normalizedList: Array<{ stream: StremioStream; fleet: string }> = [];
  const filteredByFleet = new Map<string, MutableFleetSummary>();

  const recordRejection = (
    fleet: string,
    rejections: NonNullable<ReturnType<typeof evaluateStreamFilter>['rejections']>,
  ): void => {
    let summary = filteredByFleet.get(fleet);
    if (!summary) {
      summary = { count: 0, reasons: new Map() };
      filteredByFleet.set(fleet, summary);
    }
    summary.count += 1;

    for (const rejection of rejections) {
      let reason = summary.reasons.get(rejection.code);
      if (!reason) {
        reason = { code: rejection.code, count: 0, values: new Set() };
        summary.reasons.set(rejection.code, reason);
      }
      reason.count += 1;
      if (rejection.value) reason.values.add(rejection.value);
    }
  };

  // Episode guard (gateway safety net for fleets without their own, e.g.
  // Nuvio): drop streams whose own filename/URL/title explicitly marks a
  // different season/episode than requested. Marker-free streams and season
  // packs are kept, matching the SA7 fleet guard semantics.
  const episodeGuard =
    episode && Number.isInteger(episode.season) && Number.isInteger(episode.episode) && episode.episode > 0
      ? episode
      : null;

  for (const input of fleetInputs) {
    for (const rawStream of input.streams) {
      const normalized = normalizeStreamItem(rawStream, input.fleet);
      if (!normalized) continue;
      if (episodeGuard && !streamMatchesEpisode(normalized, episodeGuard.season, episodeGuard.episode)) {
        continue;
      }
      normalizedList.push({ stream: normalized, fleet: input.fleet });
    }
  }

  // Sort: direct before external, then by resolution descending, then container,
  // then fleet priority so duplicate URLs resolve to Nuvio before Vega/SA7.
  // Decorate once so each stream's keys are inferred once instead of on every
  // comparator call.
  const sortedList = normalizedList
    .map(({ stream, fleet }) => ({
      stream,
      fleet,
      external: stream.externalUrl ? 1 : 0,
      resolution: inferResolution(stream) || 0,
      containerRank: getContainerRank(stream.url || stream.externalUrl),
      // If the same URL arrives with and without DRM metadata, keep the
      // DRM-bearing copy.
      drm: stream.drm ? 0 : 1,
      priority: fleetPriority(fleet),
    }))
    .sort(
      (a, b) =>
        a.external - b.external ||
        b.resolution - a.resolution ||
        a.containerRank - b.containerRank ||
        a.drm - b.drm ||
        a.priority - b.priority,
    );

  // Deduplicate and apply filters
  const seenKeys = new Set<string>();
  const finalStreams: StremioStream[] = [];

  for (const { stream, fleet } of sortedList) {
    const key = getStreamDedupeKey(stream);
    if (key && seenKeys.has(key)) continue;

    // Only mark the key as seen once the copy survives filtering. Otherwise a
    // filtered-out higher-ranked duplicate would suppress a valid lower-ranked
    // duplicate of the same URL.
    const evaluation = evaluateStreamFilter(stream, filterConfig);
    if (!evaluation.stream) {
      recordRejection(fleet, evaluation.rejections);
      continue;
    }
    if (key) seenKeys.add(key);
    finalStreams.push(evaluation.stream);
  }

  // Dedupe/filter use the default quality ranking; apply the viewer's chosen
  // order only after survivors are known, then enforce the output cap.
  const ordered = sortStreams(finalStreams, filterConfig.sortBy).slice(0, maxStreams);
  const filteredSummary: FilteredFleetSummary[] = [...filteredByFleet.entries()].map(
    ([fleet, summary]) => ({
      fleet,
      count: summary.count,
      reasons: [...summary.reasons.values()]
        .sort(
          (a, b) => FILTER_REASON_ORDER.indexOf(a.code) - FILTER_REASON_ORDER.indexOf(b.code),
        )
        .map((reason) => ({
          code: reason.code,
          count: reason.count,
          values: [...reason.values],
        })),
    }),
  );

  return {
    streams: manifestProxy
      ? ordered.map((stream) =>
          rewriteForcedProxyStreamUrl(rewriteManifestStreamUrl(stream, manifestProxy), manifestProxy),
        )
      : ordered,
    filteredByFleet: filteredSummary,
  };
}
