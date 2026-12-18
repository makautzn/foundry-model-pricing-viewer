// Scrapes the priority-processing region/model availability from the official Microsoft Learn page into
// src/data/priority-availability.json. The Retail Prices API lists priority meters in regions where the
// deployment type is not offered, so this table is used to hide those combinations.
// Usage: npm run refresh:priority
import { load } from 'cheerio';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const URL_ = 'https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/priority-processing';
const OUT = fileURLToPath(new URL('../src/data/priority-availability.json', import.meta.url));

const res = await fetch(URL_, { headers: { 'user-agent': 'foundry-model-pricing-viewer' } });
if (!res.ok) throw new Error(`Learn page returned ${res.status}`);
const html = await res.text();
const $ = load(html);
$('sup').remove();

const text = (el) => $(el).text().replace(/\s+/g, ' ').trim();
const scopes = {};

$('table').each((_, t) => {
  const rows = $(t).find('tr').map((__, r) => [$(r).children('th,td').map((___, c) => text(c)).get()]).get();
  const header = rows[0] ?? [];
  if (!/^region$/i.test(header[0] ?? '')) return;
  // Tab id such as "global-standard" or "datazone-standard" on the surrounding tab panel.
  const tab = $(t).closest('[data-tab]').attr('data-tab') ?? '';
  const scope = /data\s*-?zone/i.test(tab) ? 'datazone' : /global/i.test(tab) ? 'global' : null;
  if (!scope) throw new Error(`Cannot tell which deployment type the availability table belongs to (tab "${tab}")`);
  // Header cells look like "gpt-5.2,2025-12-11"; the version is not needed to match meters.
  const models = header.slice(1).map((h) => h.split(',')[0].trim().toLowerCase());
  const byRegion = {};
  for (const row of rows.slice(1)) {
    const region = row[0].toLowerCase();
    const ok = models.filter((_m, i) => /✅|✔|yes/i.test(row[i + 1] ?? ''));
    if (region) byRegion[region] = ok;
  }
  scopes[scope] = byRegion;
});

for (const s of ['global', 'datazone']) {
  if (!scopes[s] || Object.keys(scopes[s]).length === 0) throw new Error(`No ${s} availability table found; the Learn page layout may have changed.`);
}

const updated =
  $('meta[name="updated_at"]').attr('content') ??
  /updated_at:\s*([\dT:.\-Z]+)/.exec(html)?.[1] ??
  $('meta[name="ms.date"]').attr('content');

writeFileSync(OUT, JSON.stringify({ source: URL_, scrapedAt: new Date().toISOString(), pageUpdatedAt: updated ?? null, scopes }, null, 2) + '\n');
for (const [s, regions] of Object.entries(scopes)) {
  console.log(`${s}: ${Object.keys(regions).length} regions, ${new Set(Object.values(regions).flat()).size} models`);
}
console.log(`Wrote ${OUT}`);
