// scripts/dev-mock.mjs  —  npm run dev:mock
// Starts the local mock API (127.0.0.1:5199, sample data only) and the Vite dev
// server pointed at it. Used for manual local testing and by Playwright.
//
// The API URL is set in this process's environment, which takes priority over
// any .env file, so the app can only talk to the local mock API.
//
// Options: --port <vite port> (default 5173)
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { MOCK_API_HOST, MOCK_API_PORT, isMockApiRunning, startMockApiServer } from '../mock-api/server.mjs';

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const portArgIndex = args.indexOf('--port');
const vitePort = portArgIndex !== -1 ? Number(args[portArgIndex + 1]) : 5173;
if (!Number.isInteger(vitePort) || vitePort < 1024 || vitePort > 65535) {
  console.error('Use --port with a number between 1024 and 65535.');
  process.exit(1);
}

let mockServer = null;
if (await isMockApiRunning(MOCK_API_PORT)) {
  console.log(`Reusing the local mock API already running on http://${MOCK_API_HOST}:${MOCK_API_PORT}`);
} else {
  try {
    mockServer = await startMockApiServer({ port: MOCK_API_PORT });
  } catch (error) {
    console.error(`Port ${MOCK_API_PORT} is busy with something that is not the local mock API (${error.code || error.message}). Stopping.`);
    process.exit(1);
  }
  console.log(`Mock API (sample data only) on http://${MOCK_API_HOST}:${MOCK_API_PORT}/api`);
}

process.env.VITE_API_URL = `http://${MOCK_API_HOST}:${MOCK_API_PORT}/api`;
delete process.env.VITE_ALLOW_REMOTE_DEV_API;

const vite = await createServer({
  root: frontendRoot,
  configFile: path.join(frontendRoot, 'vite.config.js'),
  server: { host: '127.0.0.1', port: vitePort, strictPort: true }
});
await vite.listen();
vite.printUrls();
console.log('Signed-in pages use sample data from the local mock API. Nothing connects to MongoDB, Render or production.');

const shutdown = async () => {
  await vite.close().catch(() => {});
  if (mockServer) await new Promise(resolve => mockServer.close(resolve));
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
