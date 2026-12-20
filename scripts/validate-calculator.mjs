// Cross-checks the Azure OpenAI prices shown by the viewer against the Azure Pricing Calculator
// (https://azure.microsoft.com/pricing/calculator/). The viewer itself only uses the Retail Prices API; this
// script loads the price sheet the calculator renders for "Azure OpenAI", decodes the Retail API meters with the
// viewer's own parser and reports, per model, deployment type, token type and region, whether both agree.
//
//   npm run validate:calculator            summary + every difference
//   npm run validate:calculator -- --all   also list calculator prices the viewer has no meter for
//
// Exit code 1 when a price differs, so it can run in CI.
import { REGION_IDS, fetchJson } from '../server/retail.mjs';
import { parseRetailItems } from '../src/lib/meterParser.ts';

const CALCULATOR = 'https://azure.microsoft.com/api/v3/pricing/openai-service/calculator/?culture=en-us&discount=mca';
const RETAIL = 'https://prices.azure.com/api/retail/prices?api-version=2023-01-01-preview&currencyCode=USD';
const showAll = process.argv.includes('--all');

// Calculator model slugs that do not follow the "gpt-5-2" -> "gpt-5.2" pattern.
const ALIASES = {
  'gpt4o': 'gpt-4o-0513',
  'gptfouro-0806': 'gpt-4o-0806',
  'gptfouro-1120': 'gpt-4o-1120',
  'gpt-4o-mini': 'gpt-4o-mini-0718',
  'gpt-4-1-2025-04-14': 'gpt-4.1',
  'gpt-4-1-mini-2025-04-14': 'gpt-4.1-mini',
  'gpt-4-1-nano-2025-04-14': 'gpt-4.1-nano',
  'gpt-45-preview-2025-02-27': 'gpt-4.5-0227',
  'gpt-5-2025-08-07': 'gpt-5',
  'o1-mini-2024-0912': 'o1-mini',
  'o3-2025-04-16': 'o3-0416',
  'o3-mini-2025-0131': 'o3-mini-0131',
  'o4-mini-2025-04-16': 'o4-mini-0416',
  'o3-deep-research': 'o3-deep-research-0626',
  // Embeddings ("embedding-models-<slug>[-datazone]")
  'ada': 'embedding-ada',
};
// Legacy GPT-3.5 / GPT-4 entries have no deployment type in their key ("language-models-gptfour-eightk-prompt"); they
// are Regional Standard prices. Only these slugs are read that way, so realtime/audio/image keys are not mistaken.
const LEGACY = {
  'gptfour-eightk': 'gpt-4-8k',
  'gptfour-thirtytwok': 'gpt-4-32k',
  'gptfour-onetwentyeightk': 'gpt-4-turbo-128k',
  'gptfour-turbovision-onetwentyeightk': 'gpt-4-turbo-vision-128k',
  'gpt-turbo-fourk-0301': 'gpt-35-turbo-4k',
  'gpt-turbo-fourk-0613': 'gpt-35-turbo-4k',
  'gpt-turbo-instruct': 'gpt-35-turbo-instruct',
  'gpt-turbo-sixteenk-0613': 'gpt-35-turbo-16k',
  'gpt-turbo-sixteenk-0125': 'gpt-35-turbo-16k-0125',
  'gpt-turbo-sixteenk-1106': 'gpt-35-turbo-16k-1106',
};
// The calculator prices most models per million tokens, older ones per thousand ("perthousandapitransactions" is per
// 1,000 tokens as well: o1 input 0.015 = 15 $ per million).
const PER_MILLION = { permillion: 1, perthousandapitransactions: 1000, perthousandtokens: 1000, per1k: 1000 };
const DEPLOYMENT = {
  global: ['standard', 'global'], area: ['standard', 'datazone'], datazone: ['standard', 'datazone'], regional: ['standard', 'regional'],
  'batch-global': ['batch', 'global'], 'batch-area': ['batch', 'datazone'], 'batch-datazone': ['batch', 'datazone'],
  'priority-global': ['priority', 'global'], 'priority-area': ['priority', 'datazone'], 'priority-datazone': ['priority', 'datazone'],
};
const TOKEN = {
  prompt: 'input', completion: 'output', 'cached-prompt': 'cachedInput', cachedPrompt: 'cachedInput',
  'cache-writes': 'cacheWrite30m', 'cache-writes-30min': 'cacheWrite30m', 'cache-writes-12hr': 'cacheWrite12h',
};
const OFFER_KEY = new RegExp(`^language-models-(.+?)-(${Object.keys(DEPLOYMENT).join('|')})-(${Object.keys(TOKEN).join('|')})$`);

/** Calculator offer key -> { slug, deployment, token } in the "language-models-<slug>-<deployment>-<token>" terms. */
function describeOffer(key) {
  let m = OFFER_KEY.exec(key);
  if (m) return { slug: m[1], deployment: m[2], token: m[3] };
  if ((m = /^language-models-(.+)-(prompt|completion)$/.exec(key)) && LEGACY[m[1]]) return { slug: m[1], deployment: 'regional', token: m[2] };
  if ((m = /^embedding-models-(.+?)(-datazone)?$/.exec(key))) return { slug: m[1], deployment: m[2] ? 'datazone' : 'regional', token: 'prompt' };
  if ((m = /^(gpt-oss-120b)-(input|output)$/.exec(key))) return { slug: m[1], deployment: 'global', token: m[2] === 'input' ? 'prompt' : 'completion' };
  if ((m = /^deep-research-(.+)-(global)-(prompt|completion|cached-prompt)$/.exec(key))) return { slug: m[1], deployment: m[2], token: m[3] };
  return undefined;
}

/** Calculator prices of one offer as { regionSlug: USD per million tokens }. */
function perMillion(prices = {}) {
  for (const [unit, factor] of Object.entries(PER_MILLION)) {
    if (prices[unit]) return Object.fromEntries(Object.entries(prices[unit]).map(([r, { value }]) => [r, value * factor]));
  }
  return {};
}
// For GPT-5.6 the calculator keeps its Standard prices under "<model>-short-global-*" / "<model>-long-area-*", which
// is what its UI shows (e.g. GPT-5.6-sol (short context), Standard (On-Demand), Global: 4 $ input, 20 $ output).
// Where the same model and deployment also exist with "-context" appended, that second key carries prices the UI
// does not offer: the Flex tier under "-global" and Priority Processing Data Zone under "-area". They match the
// Retail "… Fl Gl" / "… PP DZ" meters. Without such a twin ("gpt-5-6-terra-short-context-area") it is the plain price.
const SHADOW_DEPLOYMENT = { global: ['flex', 'global'], area: ['priority', 'datazone'], datazone: ['priority', 'datazone'] };
// Calculator entries its UI never shows (no matching model or pricing strategy option) and that contradict the
// Retail Prices API. They are reported, but do not fail the check.
const UNREACHABLE = {
  'gpt-5-priority-area':
    'GPT-5 has no Priority Processing option in the calculator UI; this unused entry repeats the Standard Data Zone price, the Retail meters "5 pp inp/opt/cd inp Dz" are twice as high',
};

/** Calculator model slug -> viewer model key, context tier and whether it is the Flex tier. */
function viewerModel(slug) {
  let s = slug;
  let flex = false;
  let context = 'short';
  if (s.endsWith('-flex')) { flex = true; s = s.slice(0, -5); }
  const ctx = [[/-greater-than-272k-context/, 'long'], [/-less-than-272k-context/, 'short'], [/-long(-context)?$/, 'long'], [/-short(-context)?$/, 'short']];
  for (const [re, c] of ctx) if (re.test(s)) { context = c; s = s.replace(re, ''); break; }
  const key = LEGACY[s] ?? ALIASES[s] ?? s.replace(/^gpt-(\d)-(\d)(?=-|$)/, 'gpt-$1.$2');
  return { key, context, flex };
}

async function retailItems(filter) {
  let url = `${RETAIL}&$filter=${encodeURIComponent(filter)}`;
  const items = [];
  while (url) { const page = await fetchJson(url); items.push(...page.Items); url = page.NextPageLink; }
  return items;
}

const same = (a, b) => Math.abs(a - b) <= Math.max(1e-9, 1e-6 * Math.max(Math.abs(a), Math.abs(b)));
const fmt = (n) => (n === undefined ? '–' : String(+n.toPrecision(6)));

console.log('Loading the Pricing Calculator price sheet for Azure OpenAI and the Retail Prices API meters …');
const [calc, tokenItems, ptuItems] = await Promise.all([
  fetchJson(CALCULATOR),
  retailItems("serviceName eq 'Foundry Models' and startswith(productName, 'Azure OpenAI')"),
  retailItems("serviceName eq 'Foundry Models' and startswith(skuName, 'Provisioned Managed')"),
]);

// Calculator region slugs ("europe-west") -> ARM names ("westeurope"), limited to the regions the viewer offers.
const armOf = new Map(calc.regions.map((r) => [r.slug, r.displayName.toLowerCase().replace(/\s+/g, '')]));
const byRegion = new Map();
for (const i of [...tokenItems, ...ptuItems]) {
  if (!REGION_IDS.has(i.armRegionName)) continue;
  if (!byRegion.has(i.armRegionName)) byRegion.set(i.armRegionName, []);
  byRegion.get(i.armRegionName).push(i);
}
const viewer = new Map();
for (const [region, items] of byRegion) {
  const parsed = parseRetailItems(items);
  const prices = new Map(parsed.prices.map((p) => [`${p.modelKey}|${p.offer}|${p.scope}|${p.direction}|${p.context}`, p]));
  viewer.set(region, { prices, ptu: parsed.ptuRates });
}
const viewerModels = new Set([...viewer.values()].flatMap((v) => [...v.prices.values()].map((p) => p.modelKey)));

/* ---------- token prices ---------- */
const rows = new Map(); // "model|offer|scope|direction|context  (calculator slug)" -> results
const unmapped = new Set();
const mapped = new Set();
const skipped = new Set();
const calcSlugs = new Set(Object.keys(calc.offers).map((k) => OFFER_KEY.exec(k)).filter(Boolean).map(([, slug, deployment]) => `${slug}|${deployment}`));
const COMPARED_FAMILIES = /^(language-models|embedding-models|gpt-oss-120b|deep-research)-/;
let withoutPrices = 0;
for (const [key, offer] of Object.entries(calc.offers)) {
  if (!COMPARED_FAMILIES.test(key) || key.endsWith('-ptu') || key === 'language-models-ptu') continue;
  const d = describeOffer(key);
  if (!d) { skipped.add(key.replace(/^language-models-/, '')); continue; }
  const { slug, deployment, token } = d;
  const vm = viewerModel(slug);
  if (!viewerModels.has(vm.key)) { unmapped.add(slug); continue; }
  mapped.add(vm.key);
  const shadow = /-(short|long)-context$/.test(slug) && calcSlugs.has(`${slug.replace(/-context$/, '')}|${deployment}`);
  const [baseOffer, scope] = (shadow && SHADOW_DEPLOYMENT[deployment]) || DEPLOYMENT[deployment];
  const tuple = [vm.key, vm.flex ? 'flex' : baseOffer, scope, TOKEN[token], vm.context].join('|');
  const unreachable = UNREACHABLE[`${slug}-${deployment}`];
  const row = { equal: 0, differ: [], calcOnly: [], viewerOnly: [], unreachable };
  rows.set(`${tuple}  (calculator ${key.replace(/^language-models-/, '')})`, row);
  const perRegion = perMillion(offer.prices);
  if (!Object.keys(perRegion).length) withoutPrices++;
  const seen = new Set();
  for (const [slugRegion, value] of Object.entries(perRegion)) {
    const region = armOf.get(slugRegion);
    if (!region || !viewer.has(region)) continue;
    seen.add(region);
    const ours = viewer.get(region).prices.get(tuple)?.pricePerMillion;
    if (ours === undefined) row.calcOnly.push(`${region} ${fmt(value)}`);
    else if (same(ours, value)) row.equal++;
    else row.differ.push({ region, calc: value, ours });
  }
  for (const [region, v] of viewer) if (!seen.has(region) && v.prices.has(tuple) && Object.keys(perRegion).length) row.viewerOnly.push(region);
}

/** "calculator 1.1, viewer 0.55 in 14 regions (centralus, …)" lines, one per distinct pair of values. */
function groupDiffs(diffs) {
  const g = new Map();
  for (const d of diffs) { const k = `calculator ${fmt(d.calc)}, viewer ${fmt(d.ours)}`; g.set(k, [...(g.get(k) ?? []), d.region]); }
  return [...g].map(([k, regions]) => `${k} in ${regions.length} region${regions.length > 1 ? 's' : ''} (${regions.join(', ')})`);
}

/* ---------- PTU (hourly, 1-month and 1-year reservation per PTU) ---------- */
const PTU_OFFERS = { global: 'language-models-gpt-4o-global-ptu', datazone: 'language-models-gpt-4o-area-ptu', regional: 'language-models-ptu' };
const PTU_TERMS = { payg: 'hourly', p1m: 'reservation1m', p1y: 'reservation1y' };
const ptu = { equal: 0, differ: [], calcOnly: [] };
for (const [scope, offerKey] of Object.entries(PTU_OFFERS)) {
  for (const [term, field] of Object.entries(PTU_TERMS)) {
    for (const [slugRegion, { value }] of Object.entries(calc.offers[offerKey]?.prices?.[term] ?? {})) {
      const region = armOf.get(slugRegion);
      if (!region || !viewer.has(region)) continue;
      const ours = viewer.get(region).ptu[scope]?.[field]?.price;
      if (ours === undefined) ptu.calcOnly.push(`${scope} ${term} ${region}`);
      else if (same(ours, value)) ptu.equal++;
      else ptu.differ.push(`${scope} ${term} ${region}: calculator ${fmt(value)}, viewer ${fmt(ours)}`);
    }
  }
}

/* ---------- report ---------- */
const all = [...rows.values()].filter((r) => !r.unreachable);
const sum = (f) => all.reduce((s, r) => s + f(r), 0);
const differing = [...rows].filter(([, r]) => r.differ.length && !r.unreachable);
const ignored = [...rows].filter(([, r]) => r.differ.length && r.unreachable);
console.log(`\nCalculator: ${CALCULATOR}`);
console.log(`Retail API: ${tokenItems.length + ptuItems.length} meters, ${viewer.size} viewer regions, USD list prices\n`);
console.log(`Token prices (model · deployment · token type · region): ${sum((r) => r.equal + r.differ.length)} compared`);
console.log(`  equal:                                ${sum((r) => r.equal)}`);
console.log(`  different:                            ${sum((r) => r.differ.length)} in ${differing.length} calculator offers`);
console.log(`  calculator price, no Retail meter:    ${sum((r) => r.calcOnly.length)}`);
console.log(`  Retail meter, no calculator price:    ${sum((r) => r.viewerOnly.length)}`);
console.log(`PTU per region (hourly, 1 month, 1 year): ${ptu.equal + ptu.differ.length} compared, ${ptu.equal} equal, ${ptu.differ.length} different, ${ptu.calcOnly.length} without Retail meter`);
console.log(`Calculator models without a viewer model: ${[...unmapped].sort().join(', ') || 'none'}`);
console.log(`Viewer models the calculator does not list: ${[...viewerModels].filter((m) => !mapped.has(m)).sort().join(', ') || 'none'}`);
console.log(`Calculator offers without prices: ${withoutPrices}`);
console.log(`Calculator offers not compared (realtime, audio, image): ${skipped.size}`);

if (differing.length || ptu.differ.length) {
  console.log('\nDIFFERENCES  (viewer key: model|offer|scope|token type|context)');
  for (const [tuple, r] of differing.sort()) console.log(`  ${tuple}\n    ${groupDiffs(r.differ).join('\n    ')}`);
  for (const d of ptu.differ) console.log(`  PTU ${d}`);
}
if (ignored.length) {
  console.log('\nCALCULATOR ENTRIES NOT SHOWN IN ITS UI  (reported only, the Retail Prices API is the source of truth)');
  for (const [tuple, r] of ignored.sort()) console.log(`  ${tuple}\n    ${groupDiffs(r.differ).join('\n    ')}\n    ${r.unreachable}`);
}
const gaps = [...rows].filter(([, r]) => r.calcOnly.length);
if (gaps.length) {
  console.log(`\nCALCULATOR PRICES WITHOUT A RETAIL METER (${gaps.length} combinations)${showAll ? '' : ' – run with --all for the list'}`);
  if (showAll) for (const [tuple, r] of gaps.sort()) console.log(`  ${tuple}: ${r.calcOnly.join(', ')}`);
}
process.exitCode = differing.length || ptu.differ.length ? 1 : 0;
