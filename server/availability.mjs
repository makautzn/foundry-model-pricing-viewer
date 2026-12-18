// Which offers (and deployment scopes) are published in each region, computed from one crawl of the
// Foundry Models meters of every region. Currency does not matter for availability, so USD is used.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { API_VERSION, CACHE_DIR, ENDPOINT, REGION_IDS, TTL_MS, fetchJson } from './retail.mjs';
import { parseRetailItems } from '../src/lib/meterParser.ts';

const FILE = `${CACHE_DIR}availability.json`;
const PRIORITY_FILE = new URL('../src/data/priority-availability.json', import.meta.url);
const VERSION = 4;
let inflight = null;

async function loadPriority() {
  try { return JSON.parse(await readFile(PRIORITY_FILE, 'utf8')); } catch { return undefined; }
}

async function crawl(priority) {
  const filter = "serviceName eq 'Foundry Models'";
  let url = `${ENDPOINT}?api-version=${API_VERSION}&currencyCode=USD&$filter=${encodeURIComponent(filter)}`;
  const names = {};
  const regions = {};
  while (url) {
    const page = await fetchJson(url);
    // Parse page by page so memory stays small; every meter is classified independently of the others.
    const byRegion = new Map();
    for (const item of page.Items) {
      if (!REGION_IDS.has(item.armRegionName)) continue;
      if (!byRegion.has(item.armRegionName)) byRegion.set(item.armRegionName, []);
      byRegion.get(item.armRegionName).push(item);
    }
    for (const [region, items] of byRegion) {
      const parsed = parseRetailItems(items, priority);
      const r = (regions[region] ??= { models: new Set(), offers: {}, ptu: new Set() });
      for (const p of parsed.prices) {
        if (p.direction !== 'input') continue;
        names[p.modelKey] = p.modelName;
        r.models.add(p.modelKey);
        ((r.offers[p.offer] ??= {})[p.scope] ??= new Set()).add(p.modelKey);
      }
      for (const [scope, rate] of Object.entries(parsed.ptuRates)) if (rate.hourly) r.ptu.add(scope);
    }
    url = page.NextPageLink;
  }
  const out = {};
  for (const [region, r] of Object.entries(regions)) {
    out[region] = {
      models: [...r.models].sort(),
      offers: Object.fromEntries(Object.entries(r.offers).map(([o, scopes]) => [
        o, Object.fromEntries(Object.entries(scopes).map(([s, set]) => [s, [...set].sort()])),
      ])),
      ptu: [...r.ptu].sort(),
    };
  }
  return { version: VERSION, fetchedAt: new Date().toISOString(), priorityScrapedAt: priority?.scrapedAt ?? null, names, regions: out };
}

export async function getAvailability() {
  const priority = await loadPriority();
  try {
    const cached = JSON.parse(await readFile(FILE, 'utf8'));
    // A re-scraped priority table invalidates the cache so the new availability shows up immediately.
    if (cached.version === VERSION && cached.priorityScrapedAt === (priority?.scrapedAt ?? null)
      && Date.now() - new Date(cached.fetchedAt).getTime() < TTL_MS) return cached;
  } catch { /* no usable cache */ }
  inflight ??= crawl(priority)
    .then(async (data) => {
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(FILE, JSON.stringify(data));
      return data;
    })
    .finally(() => { inflight = null; });
  return inflight;
}
