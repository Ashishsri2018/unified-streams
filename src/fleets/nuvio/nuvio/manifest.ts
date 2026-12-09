import type { NuvioManifest, NuvioScraperEntry } from "../types.js";
import { selectEnabledProviders } from "../../../core/policy.js";

const SAFE_ID = /^[A-Za-z0-9_.-]+$/;
const PROVIDER_FILE = /^providers\/[A-Za-z0-9_.-]+\.js$/;
const MAX_SCRAPERS = 200;

export function absoluteHttpsUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (url.href.length > 4096) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function normalizeScraperFilename(raw: string): string | null {
  const trimmed = raw.trim();
  if (PROVIDER_FILE.test(trimmed)) {
    return trimmed;
  }
  const match = trimmed.match(/(?:^|\/)providers\/([A-Za-z0-9_.-]+\.js)$/);
  if (match) {
    return `providers/${match[1]}`;
  }
  return null;
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestError";
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function parseNuvioManifest(bytes: Buffer): NuvioManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(bytes.toString("utf8")));
  } catch {
    throw new ManifestError("manifest.json is not valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new ManifestError("manifest.json must contain an object");
  }
  if (!Array.isArray(parsed.scrapers)) {
    throw new ManifestError("manifest.json must contain a scrapers array");
  }
  if (parsed.scrapers.length > MAX_SCRAPERS) {
    throw new ManifestError(`manifest.json has too many scrapers (${parsed.scrapers.length})`);
  }

  const seen = new Set<string>();
  const scrapers: NuvioScraperEntry[] = [];
  for (const raw of parsed.scrapers) {
    if (!isRecord(raw)) {
      throw new ManifestError("manifest.json contains a non-object scraper");
    }
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!SAFE_ID.test(id)) {
      throw new ManifestError("manifest.json contains a scraper with an invalid id");
    }
    // Upstream manifests occasionally repeat a scraper id; tolerate it and keep the first entry.
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    const rawFilename = typeof raw.filename === "string" ? raw.filename.trim() : "";
    const filename = normalizeScraperFilename(rawFilename);
    if (!filename) {
      throw new ManifestError(`manifest.json scraper ${id} has an invalid filename`);
    }

    const supported = stringArray(raw.supportedTypes);
    const url = absoluteHttpsUrl(rawFilename) ?? undefined;
    scrapers.push({
      id,
      name: optionalString(raw.name) ?? id,
      description: optionalString(raw.description),
      version: optionalString(raw.version) ?? "0.0.0",
      author: optionalString(raw.author),
      supportedTypes: supported.length > 0 ? supported : ["movie", "tv"],
      filename,
      ...(url ? { url } : {}),
      enabled: raw.enabled !== false,
      formats: stringArray(raw.formats),
      contentLanguage: stringArray(raw.contentLanguage),
      hasSettings: raw.hasSettings === true,
      disabledPlatforms: stringArray(raw.disabledPlatforms),
    });
  }

  return {
    name: optionalString(parsed.name) ?? "Nuvio",
    version: optionalString(parsed.version) ?? "0.0.0",
    scrapers,
  };
}

export function selectScrapers(
  manifest: NuvioManifest,
  disabledIds: Iterable<string>,
  enabledIds: Iterable<string> = [],
): NuvioScraperEntry[] {
  return selectEnabledProviders(
    manifest.scrapers.filter((scraper) => scraper.enabled),
    { enabled: Array.from(enabledIds), disabled: Array.from(disabledIds) },
    (scraper) => scraper.id,
  );
}
