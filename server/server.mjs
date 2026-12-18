// Local server: serves the SPA (Vite dev middleware with --dev, otherwise ./dist) and the /api/prices proxy.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPrices, isValidCurrency, isValidRegion } from './retail.mjs';
import { getAvailability } from './availability.mjs';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT) || 5173;
// Bind to loopback locally; containers set HOST=0.0.0.0.
const host = process.env.HOST || '127.0.0.1';
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(body));
};

async function handleApi(url, res) {
  if (url.pathname === '/api/availability') {
    try {
      return json(res, 200, await getAvailability());
    } catch (e) {
      return json(res, 502, { error: String(e?.message ?? e) });
    }
  }
  if (url.pathname === '/api/prices') {
    const region = (url.searchParams.get('region') ?? 'westeurope').toLowerCase();
    const currency = (url.searchParams.get('currency') ?? 'USD').toUpperCase();
    if (!isValidRegion(region) || !isValidCurrency(currency)) return json(res, 400, { error: 'invalid region or currency' });
    try {
      return json(res, 200, await getPrices(region, currency, { refresh: url.searchParams.get('refresh') === '1' }));
    } catch (e) {
      return json(res, 502, { error: String(e?.message ?? e) });
    }
  }
  return json(res, 404, { error: 'not found' });
}

let vite;
if (dev) {
  const { createServer: createVite } = await import('vite');
  vite = await createVite({ root, server: { middlewareMode: true }, appType: 'spa' });
} else if (!existsSync(dist)) {
  console.error('dist/ not found. Run "npm run build" first, or use "npm run dev".');
  process.exit(1);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }); return res.end(); }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/healthz') return json(res, 200, { status: 'ok' });
    if (url.pathname.startsWith('/api/')) return await handleApi(url, res);
    if (vite) return vite.middlewares(req, res);

    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    let file = join(dist, rel);
    if (file !== dist && !file.startsWith(dist + sep)) { res.writeHead(403); return res.end(); }
    if (!existsSync(file) || extname(file) === '') file = join(dist, 'index.html');
    const ext = extname(file);
    // Vite emits content-hashed files under /assets, so they can be cached for a long time.
    const cache = file.startsWith(join(dist, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': cache, ...SECURITY_HEADERS });
    res.end(req.method === 'HEAD' ? undefined : await readFile(file));
  } catch (e) {
    // e.g. malformed URL escapes: never let a bad request take the process down.
    if (!res.headersSent) res.writeHead(e instanceof URIError ? 400 : 500);
    res.end();
  }
});

server.listen(port, host, () => console.log(`Foundry Model Pricing Viewer: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}${dev ? ' (dev)' : ''}`));
