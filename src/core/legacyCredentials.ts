import type { ProviderCredentialField } from './providerCredentials.js';

type JsonRecord = Record<string, unknown>;

export interface LegacyCredentialScan {
  values: Partial<Record<ProviderCredentialField, string>>;
  providerSettingsJson?: string;
  scraperSettingsJson?: string;
  stripped: ProviderCredentialField[];
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObject(raw: string | undefined): JsonRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function hasOwn(record: JsonRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function takeCredential(
  holder: JsonRecord,
  key: string,
  field: ProviderCredentialField,
  scan: LegacyCredentialScan,
): string | undefined {
  if (!hasOwn(holder, key)) return undefined;
  const raw = holder[key];
  delete holder[key];
  if (!scan.stripped.includes(field)) scan.stripped.push(field);
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value) scan.values[field] = value;
  return value || undefined;
}

function stripVegaCredentials(settings: JsonRecord, scan: LegacyCredentialScan): boolean {
  const kv = settings.kv;
  if (!isRecord(kv)) return false;
  let changed = false;
  if (hasOwn(kv, 'febboxCookie')) {
    takeCredential(kv, 'febboxCookie', 'febboxUiCookie', scan);
    changed = true;
  }

  const session = kv.kartoons_device_session;
  if (isRecord(session) && hasOwn(session, 'token')) {
    takeCredential(session, 'token', 'kartoonsToken', scan);
    changed = true;
  }
  return changed;
}

function stripNuvioCredentials(settings: JsonRecord, scan: LegacyCredentialScan): boolean {
  const fjoral = settings.fjoral;
  if (!isRecord(fjoral) || !hasOwn(fjoral, 'cinemaTvToken')) return false;
  takeCredential(fjoral, 'cinemaTvToken', 'gramCinemaToken', scan);
  return true;
}

function stripProviderSettings(settings: JsonRecord, scan: LegacyCredentialScan): boolean {
  let changed = false;
  if (isRecord(settings.vega)) {
    if (stripVegaCredentials(settings.vega, scan)) changed = true;
  }
  if (isRecord(settings.nuvio)) {
    if (stripNuvioCredentials(settings.nuvio, scan)) changed = true;
  }
  if (settings.vega === undefined) {
    if (stripVegaCredentials(settings, scan)) changed = true;
  }
  if (settings.nuvio === undefined) {
    if (stripNuvioCredentials(settings, scan)) changed = true;
  }
  return changed;
}

function stripScraperSettings(settings: JsonRecord, scan: LegacyCredentialScan): boolean {
  return stripNuvioCredentials(settings, scan);
}

/**
 * Removes credentials that were historically accepted inside provider/scraper
 * settings JSON, returning the sanitized JSON and the values found so startup
 * can migrate them into the dedicated credential store.
 */
export function extractAndStripLegacyCredentials(
  providerSettingsJson?: string,
  scraperSettingsJson?: string,
): LegacyCredentialScan {
  const scan: LegacyCredentialScan = { values: {}, stripped: [] };

  const provider = parseObject(providerSettingsJson);
  if (provider && stripProviderSettings(provider, scan)) {
    scan.providerSettingsJson = JSON.stringify(provider);
  }

  const scraper = parseObject(scraperSettingsJson);
  if (scraper && stripScraperSettings(scraper, scan)) {
    scan.scraperSettingsJson = JSON.stringify(scraper);
  }

  return scan;
}
