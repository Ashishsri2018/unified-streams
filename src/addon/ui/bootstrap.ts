import { z } from 'zod';

export const UI_TABS = ['overview', 'sources', 'filters', 'install', 'providers'] as const;
export type UiTab = (typeof UI_TABS)[number];

export interface UiBootstrap {
  baseUrl: string;
  addonName: string;
  version: string;
  adminEnabled: boolean;
  initialTab: UiTab;
  configSource: 'default' | 'url' | 'storage';
  config: Record<string, unknown>;
  defaults: Record<string, unknown>;
  theme: 'dark' | 'light';
  sidebar: 'expanded' | 'collapsed';
}

export function escapeJsonForScript(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function serializeBootstrap(bootstrap: UiBootstrap): string {
  return escapeJsonForScript(JSON.stringify(bootstrap));
}

const ThemeCookieSchema = z.enum(['dark', 'light']).catch('dark');
const SidebarCookieSchema = z.enum(['expanded', 'collapsed']).catch('expanded');
const TabSchema = z.enum(UI_TABS).catch('overview');

export function parseThemeCookie(value: string | undefined): 'dark' | 'light' {
  return ThemeCookieSchema.parse(value);
}

export function parseSidebarCookie(value: string | undefined): 'expanded' | 'collapsed' {
  return SidebarCookieSchema.parse(value);
}

export function parseTabHash(value: string | undefined): UiTab {
  return TabSchema.parse(value?.replace(/^#/, ''));
}

function readCookie(req: { headers: { cookie?: string } }, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const pair of header.split(';')) {
    const separator = pair.indexOf('=');
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(pair.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function readUiCookies(req: { headers: { cookie?: string } }): {
  theme: 'dark' | 'light';
  sidebar: 'expanded' | 'collapsed';
} {
  return {
    theme: parseThemeCookie(readCookie(req, 'us_theme')),
    sidebar: parseSidebarCookie(readCookie(req, 'us_sidebar')),
  };
}
