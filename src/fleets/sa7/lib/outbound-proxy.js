'use strict';

const { ProxyAgent } = require('undici');

function hostnameOf(target) {
  try {
    return new URL(target).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function hostMatchesSuffix(host, suffix) {
  const normalizedHost = String(host || '').trim().toLowerCase().replace(/\.+$/, '');
  const trimmedSuffix = String(suffix || '').trim().toLowerCase();
  if (!normalizedHost) return false;
  if (trimmedSuffix === '*') return true;
  const normalizedSuffix = trimmedSuffix.replace(/^\*?\.?/, '');
  if (!normalizedSuffix) return false;
  if (normalizedSuffix.endsWith('.')) {
    return (
      normalizedHost === normalizedSuffix.slice(0, -1) ||
      normalizedHost.startsWith(normalizedSuffix) ||
      normalizedHost.includes(`.${normalizedSuffix}`)
    );
  }
  return normalizedHost === normalizedSuffix || normalizedHost.endsWith(`.${normalizedSuffix}`);
}

function resolveProxyUrl(config, target) {
  if (!config || !config.residentialProxyEnabled || !config.residentialProxyUrl) return undefined;
  const host = hostnameOf(target);
  if (!host) return undefined;
  const suffixes = String(config.residentialProxyHosts || '')
    .split(',')
    .map((suffix) => suffix.trim())
    .filter(Boolean);
  if (suffixes.length === 0) return undefined;
  if (!suffixes.some((suffix) => hostMatchesSuffix(host, suffix))) return undefined;
  return config.residentialProxyUrl;
}

function proxyUrlWithCredentials(url, username, password) {
  if (!username) return url;
  const schemeEnd = String(url).indexOf('://');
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

function createDispatcherResolver(config) {
  const agents = new Map();
  return function resolveDispatcher(target) {
    const url = resolveProxyUrl(config, target);
    if (!url) return undefined;
    const key = proxyUrlWithCredentials(
      url,
      config.residentialProxyUsername,
      config.residentialProxyPassword,
    );
    let agent = agents.get(key);
    if (!agent) {
      agent = new ProxyAgent(key);
      agents.set(key, agent);
    }
    return agent;
  };
}

function axiosProxyConfig(config, target) {
  const url = resolveProxyUrl(config, target);
  if (!url) return undefined;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  const username = config.residentialProxyUsername || decodeURIComponent(parsed.username || '');
  const password = config.residentialProxyPassword || decodeURIComponent(parsed.password || '');
  return {
    protocol: parsed.protocol.replace(':', ''),
    host: parsed.hostname,
    port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
    ...(username ? { auth: { username, password } } : {}),
  };
}

module.exports = {
  hostMatchesSuffix,
  resolveProxyUrl,
  proxyUrlWithCredentials,
  createDispatcherResolver,
  axiosProxyConfig,
};
