// src/services/apiConfig.mjs
// Resolves the API base URL used by services/api.js.
//
// Development safety: while running the Vite dev server (`import.meta.env.DEV`),
// the app must never talk to the production API. A missing, invalid, or
// production API URL is refused, and every request is short-circuited inside
// the browser (see api.js) — nothing is sent anywhere.
//
// Production builds keep their existing behaviour unchanged.

export const PRODUCTION_FALLBACK_API_URL = 'https://abdulmula-fashion-erp.onrender.com/api';

// Requests are never actually sent in blocked mode; this loopback address is a
// last line of defence in case any code path builds a URL from API_BASE_URL.
export const BLOCKED_API_BASE_URL = 'http://127.0.0.1:9/__api-config-blocked__/api';

const PRODUCTION_HOST_PATTERNS = [
  /(^|\.)abdulmulafashion\.com$/i,
  /^abdulmula-fashion-erp\.onrender\.com$/i
];

export const normalizeApiBaseUrl = url => `${String(url)
  .trim()
  .replace(/\/+$/, '')
  .replace(/(?:\/api)+$/i, '')}/api`;

export const isProductionApiHost = hostname => PRODUCTION_HOST_PATTERNS.some(pattern => pattern.test(hostname));

const isLoopbackHost = hostname => (
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname === '[::1]' ||
  /^127(?:\.\d{1,3}){3}$/.test(hostname)
);

const isPrivateNetworkHost = hostname => (
  /^10(?:\.\d{1,3}){3}$/.test(hostname) ||
  /^192\.168(?:\.\d{1,3}){2}$/.test(hostname) ||
  /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(hostname)
);

const blocked = message => ({
  baseUrl: BLOCKED_API_BASE_URL,
  error: Object.assign(new Error(`[API safety] ${message}`), { code: 'DEV_API_CONFIG_BLOCKED' })
});

/**
 * @param {object} options
 * @param {string|undefined} options.configuredUrl  VITE_API_URL
 * @param {boolean} options.isDev                   import.meta.env.DEV
 * @param {boolean} [options.allowRemoteDevApi]     VITE_ALLOW_REMOTE_DEV_API === 'true'
 *   Allows a non-local *test* API during development. Production hosts are refused regardless.
 * @returns {{ baseUrl: string, error: Error|null }}
 */
export function resolveApiConfig({ configuredUrl, isDev, allowRemoteDevApi = false }) {
  const raw = typeof configuredUrl === 'string' ? configuredUrl.trim() : '';

  if (!isDev) {
    return { baseUrl: normalizeApiBaseUrl(raw || PRODUCTION_FALLBACK_API_URL), error: null };
  }

  if (!raw) {
    return blocked('VITE_API_URL is not set. Run "npm run dev:mock" to use the local sample-data API, or point VITE_API_URL at a local test API.');
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    return blocked('VITE_API_URL is not a valid URL.');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    return blocked('VITE_API_URL must use http or https.');
  }
  if (url.username || url.password) {
    return blocked('VITE_API_URL must not contain credentials.');
  }

  const hostname = url.hostname.toLowerCase();
  if (isProductionApiHost(hostname)) {
    return blocked('VITE_API_URL points to the production API. Local development must use the mock API or an isolated test API.');
  }
  if (!isLoopbackHost(hostname) && !isPrivateNetworkHost(hostname) && !allowRemoteDevApi) {
    return blocked('VITE_API_URL must point to this computer or the local network during development.');
  }

  return { baseUrl: normalizeApiBaseUrl(`${url.origin}${url.pathname}`), error: null };
}
