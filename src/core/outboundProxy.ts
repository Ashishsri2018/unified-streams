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
  const normalizedHost = host.trim().toLowerCase();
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
  const credentials = `${encodeURIComponent(username)}:${encodeURIComponent(password || '')}`;
  return url.replace('://', `://${credentials}@`);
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
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('proxy health timeout')), config.timeoutMs);
    timer.unref?.();
    const response = await fetch(checkUrl, {
      dispatcher: agent as never,
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = await response.json() as { ip?: string };
    const latencyMs = Date.now() - startedAt;
    agent.close().catch(() => undefined);
    return { ok: true, egressIp: data.ip, latencyMs };
  } catch {
    agent.close().catch(() => undefined);
    return { ok: false, latencyMs: Date.now() - startedAt };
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
