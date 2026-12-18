// Local server: serves the SPA (Vite dev middleware with --dev, otherwise ./dist) and the /api/prices proxy.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPrices, isValidCurrency, isValidRegion } from './retail.mjs';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT) || 5173;
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json',
};

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function handleApi(url, res) {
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
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  if (url.pathname.startsWith('/api/')) return handleApi(url, res);
  if (vite) return vite.middlewares(req, res);

  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  let file = join(dist, rel);
  if (!file.startsWith(dist)) { res.writeHead(403); return res.end(); }
  if (!existsSync(file) || extname(file) === '') file = join(dist, 'index.html');
  try {
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Foundry Model Pricing Viewer: http://localhost:${port}${dev ? ' (dev)' : ''}`));
