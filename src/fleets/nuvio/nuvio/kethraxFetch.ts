const VIXSRC_HOST = 'vixsrc.to';
const PLAYLIST_PREFIX = '/playlist/';

function requestUrl(input: Parameters<typeof fetch>[0]): string | null {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && 'url' in input) return input.url;
  return null;
}

function sanitizedUrl(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.hostname !== VIXSRC_HOST) return null;
  if (!url.pathname.startsWith(PLAYLIST_PREFIX)) return null;
  if (!url.searchParams.has('h')) return null;
  url.searchParams.delete('h');
  return url.href;
}

export function stripVixsrcH(input: Parameters<typeof fetch>[0]): Parameters<typeof fetch>[0] {
  const rawUrl = requestUrl(input);
  if (!rawUrl) return input;
  const next = sanitizedUrl(rawUrl);
  if (!next) return input;
  if (input instanceof Request) return new Request(next, input);
  return next;
}

export function normalizeVixsrcStream(stream: unknown): unknown {
  if (!stream || typeof stream !== 'object' || Array.isArray(stream)) return stream;
  const record = stream as Record<string, unknown>;
  const normalized: Record<string, unknown> = { ...record };
  if (typeof record.url === 'string') normalized.url = stripVixsrcH(record.url);
  if (Array.isArray(record.subtitles)) {
    normalized.subtitles = record.subtitles.map((subtitle: unknown) => {
      if (!subtitle || typeof subtitle !== 'object' || Array.isArray(subtitle)) return subtitle;
      const sub = subtitle as Record<string, unknown>;
      if (typeof sub.url !== 'string') return subtitle;
      return { ...sub, url: stripVixsrcH(sub.url) };
    });
  }
  return normalized;
}
