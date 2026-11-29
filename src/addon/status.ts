import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import { StreamHandlerContext } from './stream.js';
import { getPublicBaseUrl } from './configure.js';
import { readUiCookies } from './ui/bootstrap.js';
import { renderStatusPage } from './statusHtml.js';

export async function handleStatusPage(
  req: Request,
  res: Response,
  ctx: StreamHandlerContext,
  _startedAt: number,
  configuredPublicUrl?: string,
): Promise<void> {
  const baseUrl = getPublicBaseUrl(req, configuredPublicUrl);
  const nonce = crypto.randomBytes(16).toString('base64');
  const cookies = readUiCookies(req);

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'nonce-${nonce}' 'self'; style-src 'nonce-${nonce}' 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self';`,
  );
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }

  const html = renderStatusPage({
    addonName: 'Unified Streams',
    logoUrl: `${baseUrl}/logo.svg`,
    configureUrl: `${baseUrl}/configure`,
    scriptNonce: nonce,
    baseUrl,
    version: ctx.addonVersion,
    theme: cookies.theme,
  });

  res.status(200).send(html);
}
