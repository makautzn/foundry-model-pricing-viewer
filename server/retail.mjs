// Fetches Foundry Models prices from the official Azure Retail Prices REST API
// (https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices).
// The API sends no CORS headers, so the browser talks to this local proxy instead.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ENDPOINT = 'https://prices.azure.com/api/retail/prices';
const API_VERSION = '2023-01-01-preview';
const CACHE_DIR = fileURLToPath(new URL('../.cache/', import.meta.url));
const TTL_MS = 24 * 60 * 60 * 1000;
const inflight = new Map();

export const isValidRegion = (r) => /^[a-z0-9]{2,40}$/.test(r);
export const isValidCurrency = (c) => /^[A-Z]{3}$/.test(c);

async function fetchJson(url, attempt = 0) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if ((res.status === 429 || res.status >= 500) && attempt < 5) {
    const wait = Number(res.headers.get('retry-after')) * 1000 || 1000 * 2 ** attempt;
    await new Promise((r) => setTimeout(r, wait));
    return fetchJson(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`Retail Prices API returned HTTP ${res.status}`);
  return res.json();
}

async function fetchAll(region, currency) {
  const filter = `serviceName eq 'Foundry Models' and armRegionName eq '${region}'`;
  let url = `${ENDPOINT}?api-version=${API_VERSION}&currencyCode=${currency}&$filter=${encodeURIComponent(filter)}`;
  const items = [];
  while (url) {
    const page = await fetchJson(url);
    items.push(...page.Items);
    url = page.NextPageLink;
  }
  return items;
}

/** Returns { fetchedAt, region, currency, source, fromCache, items }; cached on disk for 24 h. */
export async function getPrices(region, currency, { refresh = false } = {}) {
  const file = `${CACHE_DIR}prices-${region}-${currency}.json`;
  if (!refresh) {
    try {
      const cached = JSON.parse(await readFile(file, 'utf8'));
      if (Date.now() - new Date(cached.fetchedAt).getTime() < TTL_MS) return { ...cached, fromCache: true };
    } catch { /* no usable cache */ }
  }
  const key = `${region}|${currency}`;
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      const items = await fetchAll(region, currency);
      const payload = { fetchedAt: new Date().toISOString(), region, currency, source: ENDPOINT, apiVersion: API_VERSION, items };
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(file, JSON.stringify(payload));
      return payload;
    })().finally(() => inflight.delete(key)));
  }
  return { ...(await inflight.get(key)), fromCache: false };
}
