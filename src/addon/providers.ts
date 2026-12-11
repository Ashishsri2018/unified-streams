import type { Request, Response } from 'express';
import { handleConfigure } from './configure.js';

/**
 * /providers is part of the dashboard shell: it serves the same configure
 * page (same sidebar) opened on the Working providers panel. The standalone
 * providers page was removed so navigation only changes on /admin.
 */
export function handleProvidersPage(
  req: Request,
  res: Response,
  options: { publicBaseUrl?: string; addonVersion: string; adminEnabled: boolean },
): void {
  handleConfigure(req, res, { ...options, initialTab: 'providers' });
}
