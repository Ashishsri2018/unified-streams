import { z } from 'zod';

export type ProviderSettings = Record<string, unknown>;
export type ScraperSettings = Record<string, Record<string, unknown>>;

export interface VegaSettings extends ProviderSettings {
  skipTimings?: boolean;
  kv?: Record<string, unknown>;
  deleteKeys?: string[];
}

const ProviderSettingsSchema = z.record(z.string(), z.unknown());
const ScraperSettingsSchema = z.record(z.string(), z.record(z.string(), z.unknown()));
const VegaSettingsSchema = z
  .object({
    skipTimings: z.boolean().optional(),
    kv: z.record(z.string(), z.unknown()).optional(),
    deleteKeys: z.array(z.string().min(1)).optional(),
  })
  .catchall(z.unknown());

function parseJson(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export function parseProviderSettings(raw: string | undefined): ProviderSettings {
  const parsed = ProviderSettingsSchema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : {};
}

export function parseScraperSettings(raw: string | undefined): ScraperSettings {
  const parsed = ScraperSettingsSchema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : {};
}

export function parseVegaSettings(raw: string | undefined): VegaSettings {
  const parsed = VegaSettingsSchema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : {};
}
