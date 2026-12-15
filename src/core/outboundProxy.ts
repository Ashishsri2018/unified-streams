import { ProxyAgent } from 'undici';
import { RESIDENTIAL_PROXY_HOST_SUFFIXES } from './residentialProxyHosts.js';

export interface ResidentialProxyConfig {
  enabled: boolean;
  url: string | undefined;
  username: string | undefined;
  password: string | undefined;
  hosts: string | undefined;
  timeoutMs: number;
}

export interface ProxyHealthResult {
  ok: boolean;
  egressIp?: string;
  latencyMs: number;
}

export function hostMatchesSuffix(host: string, suffix: string): boolean {
  const normalizedHost = host.trim().toLowerCase().replace(/\.+$/, '');
  const trimmedSuffix = suffix.trim().toLowerCase();
  if (!normalizedHost) return false;
  if (trimmedSuffix === '*') return true;
  const normalizedSuffix = trimmedSuffix.replace(/^\*?\.?/, '');
  if (!normalizedSuffix) return false;
  if (normalizedSuffix.endsWith('.')) {
    // Label patterns such as "hubcloud." match hubcloud.* and *.hubcloud.*.
    return (
      normalizedHost === normalizedSuffix.slice(0, -1) ||
      normalizedHost.startsWith(normalizedSuffix) ||
      normalizedHost.includes(`.${normalizedSuffix}`)
    );
  }
  // Plain domains such as "hubcloud.cx" match the domain and its subdomains.
  return normalizedHost === normalizedSuffix || normalizedHost.endsWith(`.${normalizedSuffix}`);
}

export function resolveProxyUrl(
  config: ResidentialProxyConfig,
  target: string,
): string | undefined {
  if (!config.enabled || !config.url) return undefined;
  const host = hostnameFrom(target);
  if (!host) return undefined;
  const suffixList = config.hosts
    ? config.hosts.split(',').map((s) => s.trim()).filter(Boolean)
    : RESIDENTIAL_PROXY_HOST_SUFFIXES;
  if (suffixList.length === 0) return undefined;
  const matches = suffixList.some((suffix) => hostMatchesSuffix(host, suffix));
  if (!matches) return undefined;
  return config.url;
}

function hostnameFrom(target: string): string | undefined {
  try {
    return new URL(target).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function proxyUrlWithCredentials(
  url: string,
  username: string | undefined,
  password: string | undefined,
): string {
  if (!username) return url;
  const schemeEnd = url.indexOf('://');
  if (schemeEnd <= 0) return url;
  try {
    new URL(url);
  } catch {
    return url;
  }
  const credentials = `${encodeURIComponent(username)}:${encodeURIComponent(password || '')}`;
  const authorityStart = schemeEnd + 3;
  const candidates = [
    url.indexOf('/', authorityStart),
    url.indexOf('?', authorityStart),
    url.indexOf('#', authorityStart),
  ].filter((index) => index >= 0);
  const authorityEnd = candidates.length > 0 ? Math.min(...candidates) : url.length;
  const authority = url.slice(authorityStart, authorityEnd);
  const at = authority.lastIndexOf('@');
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  if (!hostPort) return url;
  return `${url.slice(0, authorityStart)}${credentials}@${hostPort}${url.slice(authorityEnd)}`;
}

export function buildProxyAgent(config: ResidentialProxyConfig): ProxyAgent | undefined {
  if (!config.enabled || !config.url) return undefined;
  return new ProxyAgent(proxyUrlWithCredentials(config.url, config.username, config.password));
}

export class ProxyAgentCache {
  private readonly agents = new Map<string, ProxyAgent>();

  constructor(private readonly config: ResidentialProxyConfig) {}

  resolve(target: string): ProxyAgent | undefined {
    const url = resolveProxyUrl(this.config, target);
    if (!url) return undefined;
    const key = proxyUrlWithCredentials(url, this.config.username, this.config.password);
    let agent = this.agents.get(key);
    if (!agent) {
      agent = new ProxyAgent(key);
      this.agents.set(key, agent);
    }
    return agent;
  }

  close(): void {
    for (const agent of this.agents.values()) {
      agent.close().catch(() => undefined);
    }
    this.agents.clear();
  }
}

export let proxyAgent: ProxyAgent | undefined;

export function setProxyAgent(agent: ProxyAgent | undefined): void {
  if (proxyAgent && proxyAgent !== agent) {
    proxyAgent.close().catch(() => undefined);
  }
  proxyAgent = agent;
}

export async function checkProxyHealth(
  config: ResidentialProxyConfig,
  checkUrl = 'https://api.ipify.org?format=json',
): Promise<ProxyHealthResult> {
  const startedAt = Date.now();
  if (!config.enabled || !config.url) {
    return { ok: false, latencyMs: Date.now() - startedAt };
  }
  const agent = buildProxyAgent(config);
  if (!agent) {
    return { ok: false, latencyMs: Date.now() - startedAt };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('proxy health timeout')), config.timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(checkUrl, {
      dispatcher: agent as never,
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, latencyMs: Date.now() - startedAt };
    }
    const data: unknown = await response.json();
    const rawIp =
      data && typeof data === 'object' && !Array.isArray(data)
        ? (data as { ip?: unknown }).ip
        : undefined;
    const egressIp = typeof rawIp === 'string' ? rawIp.trim() : '';
    const latencyMs = Date.now() - startedAt;
    return egressIp ? { ok: true, egressIp, latencyMs } : { ok: true, latencyMs };
  } catch {
    return { ok: false, latencyMs: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
    agent.close().catch(() => undefined);
  }
}

export function redactProxyUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.password) u.password = '***';
    if (u.username) u.username = '***';
    return u.href;
  } catch {
    return undefined;
  }
}
