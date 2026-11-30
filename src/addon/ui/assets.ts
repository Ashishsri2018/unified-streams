import type { Request, Response } from 'express';
import { UI_TOKENS_CSS } from './tokens.js';
import { UI_LAYOUT_CSS } from './layout.js';
import { UI_COMPONENTS_CSS } from './components.js';
import { UI_CLIENT_JS } from './client.js';

export const UI_CSS = compactCss(`${UI_TOKENS_CSS}\n${UI_LAYOUT_CSS}\n${UI_COMPONENTS_CSS}`);
export const UI_JS = compactJs(UI_CLIENT_JS);

/** Inline critical tokens only; the full stylesheet loads from the asset route. */
export const UI_CRITICAL_CSS = `:root{color-scheme:dark;--bg:#101114;--surface:#17191f;--text:#f4f7fb}
:root[data-theme="light"]{color-scheme:light;--bg:#f4f6fa;--surface:#ffffff;--text:#151821}
body{margin:0;min-height:100dvh;background:var(--bg);color:var(--text);font-family:ui-sans-serif,system-ui,sans-serif}`;


/** Removes comments and redundant whitespace. The current CSS has no strings
 * that depend on internal whitespace or comment-like text. */
function compactCss(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}');
}

/** Collapses whitespace outside quoted strings. Regex literals are not tracked,
 * so keep client regexes free of internal whitespace and comment markers. */
function compactJs(source: string): string {
  let output = '';
  let quote: string | null = null;
  let escaped = false;
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (quote !== null) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      output += char;
      index += 1;
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (/\s/.test(char)) {
      let nextIndex = index;
      while (nextIndex < source.length && /\s/.test(source[nextIndex]!)) nextIndex += 1;
      const previous = output[output.length - 1] ?? '';
      const next = source[nextIndex] ?? '';
      const needsSeparator = /[A-Za-z0-9_$]/.test(previous) && /[A-Za-z0-9_$]/.test(next);
      const beforeRegex = /(return|throw|case|delete|void|typeof|instanceof|new|yield|await)$/.test(output.slice(-12)) && next === '/';
      if (needsSeparator || beforeRegex) output += ' ';
      index = nextIndex;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

/** Stable FNV-1a digest used for asset URLs and ETags. */
export function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const UI_CSS_VERSION = hashString(UI_CSS);
export const UI_JS_VERSION = hashString(UI_JS);
export const UI_CSS_URL = `/ui/app.css?v=${UI_CSS_VERSION}`;
export const UI_JS_URL = `/ui/app.js?v=${UI_JS_VERSION}`;

function sendAsset(kind: 'css' | 'js', req: Request, res: Response): void {
  const body = kind === 'css' ? UI_CSS : UI_JS;
  const etag = `"${kind === 'css' ? UI_CSS_VERSION : UI_JS_VERSION}"`;
  res.setHeader('Content-Type', kind === 'css' ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('ETag', etag);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }
  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }
  res.status(200).send(body);
}

export function handleUiCss(req: Request, res: Response): void {
  sendAsset('css', req, res);
}

export function handleUiJs(req: Request, res: Response): void {
  sendAsset('js', req, res);
}

/** Kept as a compatibility alias for pages that still share the status CSS. */
export function getSharedCss(): string {
  return UI_CSS;
}
