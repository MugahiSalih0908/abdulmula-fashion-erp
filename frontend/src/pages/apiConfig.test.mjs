import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BLOCKED_API_BASE_URL,
  PRODUCTION_FALLBACK_API_URL,
  isProductionApiHost,
  resolveApiConfig
} from '../services/apiConfig.mjs';

const dev = (configuredUrl, extra = {}) => resolveApiConfig({ configuredUrl, isDev: true, ...extra });

test('development refuses a missing API URL instead of falling back to production', () => {
  for (const value of [undefined, '', '   ']) {
    const result = dev(value);
    assert.equal(result.error?.code, 'DEV_API_CONFIG_BLOCKED');
    assert.equal(result.baseUrl, BLOCKED_API_BASE_URL);
    assert.notEqual(result.baseUrl, PRODUCTION_FALLBACK_API_URL);
  }
});

test('development refuses invalid URLs, non-http protocols and embedded credentials', () => {
  for (const value of ['not a url', 'ftp://127.0.0.1/api', 'javascript:alert(1)', 'http://user:secret@127.0.0.1:5199/api']) {
    assert.equal(dev(value).error?.code, 'DEV_API_CONFIG_BLOCKED', value);
  }
});

test('development always refuses production API hosts, even with the remote opt-in', () => {
  const productionUrls = [
    'https://api.abdulmulafashion.com/api',
    'https://app.abdulmulafashion.com',
    'https://www.abdulmulafashion.com/api',
    'https://ABDULMULAFASHION.COM',
    'https://abdulmula-fashion-erp.onrender.com/api',
    PRODUCTION_FALLBACK_API_URL
  ];
  for (const url of productionUrls) {
    assert.equal(dev(url).error?.code, 'DEV_API_CONFIG_BLOCKED', url);
    assert.equal(dev(url, { allowRemoteDevApi: true }).error?.code, 'DEV_API_CONFIG_BLOCKED', url);
  }
  assert.equal(isProductionApiHost('api.abdulmulafashion.com'), true);
  assert.equal(isProductionApiHost('abdulmulafashion.com.example.net'), false);
});

test('development accepts the local mock API, localhost and the local network', () => {
  assert.deepEqual(dev('http://127.0.0.1:5199/api'), { baseUrl: 'http://127.0.0.1:5199/api', error: null });
  assert.equal(dev('http://localhost:5000').baseUrl, 'http://localhost:5000/api');
  assert.equal(dev('http://[::1]:5199/api/').baseUrl, 'http://[::1]:5199/api');
  assert.equal(dev('http://192.168.1.20:5199').baseUrl, 'http://192.168.1.20:5199/api');
  assert.equal(dev('http://10.0.0.5:5199/api').error, null);
  assert.equal(dev('http://172.20.1.2:5199/api').error, null);
});

test('development refuses other remote APIs unless a non-production test API is explicitly allowed', () => {
  assert.equal(dev('https://staging.example.com/api').error?.code, 'DEV_API_CONFIG_BLOCKED');
  assert.equal(dev('https://staging.example.com/api', { allowRemoteDevApi: true }).baseUrl, 'https://staging.example.com/api');
});

test('the blocked base URL can only ever point at this computer', () => {
  assert.equal(new URL(BLOCKED_API_BASE_URL).hostname, '127.0.0.1');
});

test('production builds keep their existing API URL behaviour', () => {
  assert.deepEqual(resolveApiConfig({ configuredUrl: undefined, isDev: false }), { baseUrl: PRODUCTION_FALLBACK_API_URL, error: null });
  assert.equal(resolveApiConfig({ configuredUrl: 'https://api.abdulmulafashion.com/api/', isDev: false }).baseUrl, 'https://api.abdulmulafashion.com/api');
  assert.equal(resolveApiConfig({ configuredUrl: 'https://api.abdulmulafashion.com', isDev: false }).baseUrl, 'https://api.abdulmulafashion.com/api');
});

test('the API client uses the guard and short-circuits every request when it is blocked', () => {
  const api = readFileSync('src/services/api.js', 'utf8');
  assert.match(api, /resolveApiConfig\(\{\s*configuredUrl: import\.meta\.env\.VITE_API_URL,\s*isDev: import\.meta\.env\.DEV/);
  assert.match(api, /adapter: \(\) => Promise\.reject\(API_CONFIG_ERROR\)/);
  assert.doesNotMatch(api, /onrender\.com/, 'the production URL lives only in apiConfig.mjs');
});

test('the Vite dev server never proxies to production', () => {
  const viteConfig = readFileSync('vite.config.js', 'utf8');
  assert.doesNotMatch(viteConfig, /onrender\.com|abdulmulafashion\.com/);
  assert.match(viteConfig, /'\/api': \{ target: 'http:\/\/127\.0\.0\.1:5199'/);
});
