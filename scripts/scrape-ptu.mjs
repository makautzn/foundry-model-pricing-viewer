// Scrapes the per-model PTU sizing parameters from the official Microsoft Learn page into src/data/ptu-sizing.json.
// Usage: npm run refresh:ptu
import { load } from 'cheerio';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const URL_ = 'https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/provisioned-throughput-sizing';
const OUT = fileURLToPath(new URL('../src/data/ptu-sizing.json', import.meta.url));

const num = (s) => {
  const m = /^\s*([\d,]+(?:\.\d+)?)/.exec(s ?? '');
  return m ? Number(m[1].replace(/,/g, '')) : null;
};

const slug = (s) => s.trim().toLowerCase().replace(/\s+/g, '-');

const res = await fetch(URL_, { headers: { 'user-agent': 'foundry-model-pricing-viewer' } });
if (!res.ok) throw new Error(`Learn page returned ${res.status}`);
const html = await res.text();
const $ = load(html);
$('sup').remove();

const cells = (row) => $(row).children('th,td').map((_, c) => $(c).text().replace(/\s+/g, ' ').trim()).get();
const tables = $('table').map((_, t) => {
  const rows = $(t).find('tr').map((__, r) => [cells(r)]).get();
  return { header: rows[0] ?? [], rows: rows.slice(1) };
}).get();

const models = new Map();

// 1) Deployment-parameter tables ("Topic | model1 | model2 ...")
for (const t of tables.filter((x) => /^topic$/i.test(x.header[0]))) {
  const cols = t.header.slice(1).map((h) => {
    const [name, version] = h.split(',').map((x) => x.trim());
    return { name: name.toLowerCase(), version };
  });
  const byTopic = (re) => t.rows.find((r) => re.test(r[0]));
  const rGlobalMin = byTopic(/global.*minimum/i);
  const rGlobalInc = byTopic(/global.*scale/i);
  const rRegMin = byTopic(/regional.*minimum/i);
  const rRegInc = byTopic(/regional.*scale/i);
  const rTpm = byTopic(/input tpm per ptu/i);
  const rRatio = byTopic(/output-to-input/i);
  cols.forEach((c, i) => {
    const ratioText = rRatio?.[i + 1] ?? '';
    const ratio = num(ratioText);
    const tpm = num(rTpm?.[i + 1]);
    let method = 'ratio';
    let note;
    if (/image/i.test(ratioText) || /image/i.test(c.name)) { method = 'unsupported'; note = 'Image models use a different sizing method (see Learn page).'; }
    else if (/newer model/i.test(ratioText)) method = 'normalized';
    models.set(c.name, {
      model: c.name,
      version: c.version,
      inputTpmPerPtu: tpm,
      outputToInputRatio: method === 'ratio' ? ratio : null,
      globalDzMin: num(rGlobalMin?.[i + 1]),
      globalDzIncrement: num(rGlobalInc?.[i + 1]),
      regionalMin: num(rRegMin?.[i + 1]),
      regionalIncrement: num(rRegInc?.[i + 1]),
      method,
      ...(note ? { note } : {}),
    });
  });
}

// 2) Normalized token weights for GPT-6 and newer
const wt = tables.find((x) => /^token type$/i.test(x.header[0]) && /normalized token cost/i.test(x.header[1] ?? '') && x.rows.some((r) => /short-context input/i.test(r[0])));
if (wt) {
  const rowFor = (re) => wt.rows.find((r) => re.test(r[0]));
  const keys = {
    shortInput: /^short-context input$/i,
    shortCachedInput: /^short-context cached input$/i,
    shortCacheWrite30m: /^short-context 30-minute/i,
    shortCacheWrite12h: /^short-context 12-hour/i,
    shortOutput: /^short-context output$/i,
    longInput: /^long-context input$/i,
    longCachedInput: /^long-context cached input$/i,
    longCacheWrite30m: /^long-context 30-minute/i,
    longCacheWrite12h: /^long-context 12-hour/i,
    longOutput: /^long-context output$/i,
  };
  wt.header.slice(1).forEach((h, ci) => {
    const names = h.replace(/normalized token cost/i, '').split('/').map(slug);
    const weights = {};
    for (const [k, re] of Object.entries(keys)) weights[k] = num(rowFor(re)?.[ci + 1]);
    for (const n of names) {
      const m = models.get(n);
      if (m) { m.weights = weights; m.method = 'normalized'; }
    }
  });
}

// 3) Normalized TPM per PTU table can differ from Input TPM per PTU in future; read it if present.
const nt = tables.find((x) => /normalized tpm per ptu/i.test(x.header.join(' ')));
if (nt) {
  for (const r of nt.rows) {
    const m = models.get(r[0].toLowerCase());
    const v = num(r[3]);
    if (m && v) m.inputTpmPerPtu = v;
  }
}

const list = [...models.values()].filter((m) => m.inputTpmPerPtu);
for (const m of list) {
  if (m.method === 'normalized' && !m.weights) throw new Error(`No normalized weights found for ${m.model}`);
  if (m.method === 'ratio' && m.outputToInputRatio == null) throw new Error(`No output-to-input ratio for ${m.model}`);
}

const updated =
  $('meta[name="updated_at"]').attr('content') ??
  /updated_at:\s*([\dT:.\-Z]+)/.exec(html)?.[1] ??
  $('meta[name="ms.date"]').attr('content');

writeFileSync(OUT, JSON.stringify({ source: URL_, scrapedAt: new Date().toISOString(), pageUpdatedAt: updated ?? null, models: list }, null, 2) + '\n');
console.log(`Wrote ${list.length} models to ${OUT}`);
for (const m of list) console.log(m.model.padEnd(24), m.method.padEnd(11), m.inputTpmPerPtu, m.outputToInputRatio, m.globalDzMin, m.globalDzIncrement, m.regionalMin, m.regionalIncrement);
