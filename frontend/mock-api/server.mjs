// mock-api/server.mjs
// Local mock API for development and Playwright tests — SAMPLE DATA ONLY.
//
// Safety properties:
//   • Uses only node:http. No database driver and no requests to other machines —
//     the only request it makes is a health check to itself on 127.0.0.1.
//   • Listens on 127.0.0.1 only (not reachable from other devices on the network).
//   • All data lives in memory and resets when the process stops.
//
// Run on its own with:  node mock-api/server.mjs
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createMockApi } from './router.mjs';

export const MOCK_API_HOST = '127.0.0.1';
export const MOCK_API_PORT = 5199;
export const MOCK_API_SIGNATURE = 'abdulmula-local-mock-api';
const MAX_BODY_BYTES = 1024 * 1024;
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/;

function corsHeaders(origin) {
  if (!origin || !LOCAL_ORIGIN.test(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    Vary: 'Origin'
  };
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 }));
      }
    });
    request.on('error', reject);
  });
}

export function createMockApiServer() {
  const api = createMockApi();

  return http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const send = (status, body) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Mock-Api': MOCK_API_SIGNATURE,
        ...corsHeaders(origin)
      });
      response.end(JSON.stringify(body));
    };

    if (request.method === 'OPTIONS') {
      response.writeHead(204, corsHeaders(origin));
      response.end();
      return;
    }

    const url = new URL(request.url, `http://${MOCK_API_HOST}`);
    if (url.pathname === '/__mock/health') {
      send(200, { mock: true, signature: MOCK_API_SIGNATURE, sampleDataOnly: true });
      return;
    }

    try {
      const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) ? await readJsonBody(request) : {};
      const result = api.handle({
        method: request.method,
        pathname: url.pathname,
        query: url.searchParams,
        body,
        headers: request.headers
      });
      send(result.status, result.body);
    } catch (error) {
      send(error.status || 500, { success: false, message: error.message || 'Mock API error.' });
    }
  });
}

export async function isMockApiRunning(port = MOCK_API_PORT) {
  try {
    const response = await fetch(`http://${MOCK_API_HOST}:${port}/__mock/health`, { signal: AbortSignal.timeout(1000) });
    const body = await response.json();
    return body?.signature === MOCK_API_SIGNATURE;
  } catch {
    return false;
  }
}

export function startMockApiServer({ port = MOCK_API_PORT } = {}) {
  const server = createMockApiServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, MOCK_API_HOST, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

const runDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (runDirectly) {
  const port = Number(process.env.MOCK_API_PORT) || MOCK_API_PORT;
  startMockApiServer({ port })
    .then(() => console.log(`Mock API (sample data only) listening on http://${MOCK_API_HOST}:${port}/api`))
    .catch(error => {
      console.error(`Could not start the mock API on port ${port}: ${error.message}`);
      process.exit(1);
    });
}
