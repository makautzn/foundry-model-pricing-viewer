import './style.css';
import sizingJson from './data/ptu-sizing.json';
import priorityJson from './data/priority-availability.json';
import { buildCatalog, computePayg, computePtu, findSizing, workloadTpm, type CacheTtl, type Catalog, type CatalogModel, type Workload } from './lib/pricing';
import { chartOptions } from './lib/chartData';
import type { PriorityAvailabilityFile, PtuSizingFile, Scope } from './lib/types';
import { CURRENCIES, REGIONS, fetchAvailability, fetchPrices, type AvailabilityResponse, type PricesResponse } from './ui/api';
import { renderBubble } from './ui/bubble';
import { buildCharts, type ChartTab } from './ui/charts';
import { clear, h } from './ui/dom';
import { dateOnly, compactTokens, num } from './ui/format';
import { stageTitle } from './ui/stageHelp';
import { ALL_LEAVES, buildTree, offerIdOf, type LeafDef, type LeafView } from './ui/tree';

const sizing = sizingJson as unknown as PtuSizingFile;
const priorityAvailability = priorityJson as unknown as PriorityAvailabilityFile;

interface State {
  modelKey: string;
  region: string;
  currency: string;
  mode: 'tpm' | 'rpm';
  tpm: number;
  inputShare: number; // percent
  rpm: number;
  promptTokens: number;
  responseTokens: number;
  cacheRate: number; // percent
  cacheWriteRate: number; // percent
  cacheTtl: CacheTtl;
  avgToPeak: number; // percent
  hours: number;
  context: 'short' | 'long';
  discount: number; // percent
  reservation: 'none' | '1m' | '1y';
  chartsOpen: boolean;
  chartTab: ChartTab;
  chartScope: Scope;
}

const DEFAULTS: State = {
  modelKey: 'gpt-5.2', region: 'westeurope', currency: 'USD', mode: 'tpm', tpm: 100_000, inputShare: 80, rpm: 1000,
  promptTokens: 200, responseTokens: 20, cacheRate: 0, cacheWriteRate: 0, cacheTtl: '30m', avgToPeak: 100, hours: 730, context: 'short', discount: 0, reservation: 'none',
  chartsOpen: true, chartTab: 'perM', chartScope: 'global',
};

const STORE_KEY = 'foundry-pricing-viewer.v1';
const state: State = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') };
// While an offer filter is active the model and region are cleared (empty strings); the last real selection
// is what gets persisted and what comes back when the filter is released.
let lastModel = state.modelKey;
let lastRegion = state.region;
const save = () => {
  if (state.modelKey) lastModel = state.modelKey;
  if (state.region) lastRegion = state.region;
  localStorage.setItem(STORE_KEY, JSON.stringify({ ...state, modelKey: lastModel, region: lastRegion }));
};

let catalog: Catalog | null = null;
let prices: PricesResponse | null = null;
let views = new Map<string, LeafView>();
let currentModel: CatalogModel | undefined;
let offerFilter: string | null = null;
let scopeFilter: Scope | null = null;
let availability: AvailabilityResponse | null = null;
let availabilityFailed = false;

const app = document.getElementById('app')!;
const statusEl = h('div', { class: 'status-text' });
const modelList = h('datalist', { id: 'model-list' });
const bubble = h('div', { class: 'bubble', role: 'tooltip' });
document.body.append(bubble);

/* ---------- funnel form ---------- */

type Key = keyof State;
const inputs = new Map<Key, HTMLInputElement | HTMLSelectElement>();

function numField(key: Key, label: string, opts: { min?: number; max?: number; step?: number; suffix?: string; hint?: string }) {
  const input = h('input', { type: 'number', min: opts.min, max: opts.max, step: opts.step ?? 1, value: String(state[key]), id: `f-${key}` });
  // An empty field counts as 0 right away; the 0 is written into the field when it loses focus, so typing is not disturbed.
  input.addEventListener('input', () => {
    const v = input.value === '' ? 0 : Number(input.value);
    if (Number.isNaN(v)) return;
    (state[key] as number) = v;
    changed();
  });
  const fillEmpty = () => { if (input.value === '') input.value = '0'; };
  input.addEventListener('change', fillEmpty);
  input.addEventListener('blur', fillEmpty);
  inputs.set(key, input);
  return h('label', { class: 'field', 'data-key': key, title: opts.hint }, h('span', { class: 'lbl' }, label),
    h('span', { class: 'ctl' }, input, opts.suffix ? h('span', { class: 'suffix' }, opts.suffix) : null));
}

function selectField(key: Key, label: string, options: [string, string][], onChange?: () => void, hint?: string) {
  const sel = h('select', { id: `f-${key}` }, ...options.map(([v, t]) => h('option', { value: v }, t)));
  sel.value = String(state[key]);
  sel.addEventListener('change', () => {
    (state[key] as string) = sel.value;
    onChange ? onChange() : changed();
  });
  inputs.set(key, sel);
  return h('label', { class: 'field', 'data-key': key, title: hint }, h('span', { class: 'lbl' }, label), h('span', { class: 'ctl' }, sel));
}

const modelInput = h('input', { type: 'text', list: 'model-list', id: 'f-model', placeholder: 'Type to search models…', autocomplete: 'off', spellcheck: 'false' });
const pickModel = (text: string): boolean => {
  const t = text.trim().toLowerCase();
  // Only models that are currently allowed (all of them, or those published for the active offer filter).
  const m = allowedModels().find((x) => x.name.toLowerCase() === t || x.key === t);
  if (!m) return false;
  if (m.key !== state.modelKey) { state.modelKey = m.key; changed(); if (offerFilter) applyOfferFilter(); }
  return true;
};
// A native datalist filters by the current text, so clear the box on focus to show every model.
modelInput.addEventListener('focus', () => { modelInput.placeholder = currentModel?.name || 'Select a model…'; modelInput.value = ''; });
modelInput.addEventListener('input', (e) => {
  const type = (e as InputEvent).inputType;
  // Typing continues; only an option picked from the list (replacement text) selects immediately.
  if (type === 'insertText' || type === 'deleteContentBackward' || type === 'deleteContentForward') return;
  if (pickModel(modelInput.value)) modelInput.blur();
});
modelInput.addEventListener('change', () => { pickModel(modelInput.value); });
modelInput.addEventListener('blur', () => { modelInput.value = currentModel?.name ?? modelName(state.modelKey); });

const modeToggle = h('div', { class: 'seg', role: 'group', 'aria-label': 'Workload input' },
  ...(['tpm', 'rpm'] as const).map((m) => {
    const b = h('button', { type: 'button', 'data-mode': m }, m === 'tpm' ? 'Tokens per minute' : 'Requests per minute');
    b.addEventListener('click', () => { state.mode = m; changed(); });
    return b;
  }));

const filterNote = h('p', { class: 'filter-note', hidden: true });

const funnel = h('section', { class: 'funnel' },
  h('div', { class: 'stage stage-1' },
    stageTitle(1),
    filterNote,
    h('div', { class: 'stage-body' },
      h('label', { class: 'field grow', 'data-key': 'model' }, h('span', { class: 'lbl' }, 'Model'), h('span', { class: 'ctl' }, modelInput), modelList),
      selectField('region', 'Region', REGIONS, () => { applyOfferFilter(); void loadPrices(); }, 'Global and Data Zone meters are billed per region.'),
      selectField('currency', 'Currency', CURRENCIES.map((c) => [c, c]), () => void loadPrices(), 'Non-USD prices are indicative.'),
    )),
  h('div', { class: 'stage stage-2' },
    stageTitle(2),
    h('div', { class: 'stage-body' },
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Describe workload as'), modeToggle),
      numField('tpm', 'Peak TPM (tokens / min)', { min: 0, step: 1000, hint: 'Input + output tokens per minute.' }),
      numField('inputShare', 'Input share of tokens', { min: 0, max: 100, step: 1, suffix: '%' }),
      numField('rpm', 'Peak RPM', { min: 0, step: 10 }),
      numField('promptTokens', 'Avg prompt size', { min: 0, step: 10, suffix: 'tokens' }),
      numField('responseTokens', 'Avg response size', { min: 0, step: 10, suffix: 'tokens' }),
      numField('cacheRate', 'Prompt cache rate', { min: 0, max: 100, step: 5, suffix: '%', hint: 'Share of input tokens served from cache (cache reads).' }),
      numField('cacheWriteRate', 'Cache writes', { min: 0, max: 100, step: 5, suffix: '%', hint: 'Share of input tokens written to the prompt cache. Billed at the cache-write price and weighted more in PTU sizing. GPT-6 and newer.' }),
      selectField('cacheTtl', 'Cache retention', [['30m', '30 minutes'], ['12h', '12 hours']], undefined, '12-hour cache writes cost twice as much as 30-minute ones.'),
    )),
  h('div', { class: 'stage stage-3' },
    stageTitle(3),
    h('div', { class: 'stage-body' },
      numField('avgToPeak', 'Average load vs. peak', { min: 0, max: 100, step: 5, suffix: '%', hint: 'Pay-as-you-go bills average usage; PTUs are sized for peak.' }),
      numField('hours', 'Hours per month', { min: 0, max: 744, step: 1 }),
      selectField('context', 'Context tier', [['short', 'Short context'], ['long', 'Long context']], undefined, 'Where the model publishes long-context prices.'),
      selectField('reservation', 'PTU reservation', [['none', 'None (hourly)'], ['1m', '1 month'], ['1y', '1 year']]),
    )),
  h('div', { class: 'stage stage-4' },
    stageTitle(4),
    h('div', { class: 'stage-body' },
      numField('discount', 'Discount off list price', { min: 0, max: 100, step: 0.5, suffix: '%', hint: 'Applies to all pay-as-you-go prices (Standard, Priority Processing, Batch) and to hourly Provisioned (PTU), not to PTU reservations.' }),
    )),
);

function syncFormVisibility() {
  const writes = supportsCacheWrites();
  for (const el of funnel.querySelectorAll<HTMLElement>('[data-key]')) {
    const k = el.dataset.key;
    const tpmOnly = k === 'tpm' || k === 'inputShare';
    const rpmOnly = k === 'rpm' || k === 'promptTokens' || k === 'responseTokens';
    const writeOnly = k === 'cacheWriteRate' || k === 'cacheTtl';
    el.hidden = (tpmOnly && state.mode !== 'tpm') || (rpmOnly && state.mode !== 'rpm') || (k === 'context' && !currentModel?.hasLongContext) || (writeOnly && !writes);
  }
  for (const b of modeToggle.querySelectorAll('button')) b.classList.toggle('on', b.dataset.mode === state.mode);
}

/** Cache writes are a separate token type only for models that publish cache-write prices or normalized PTU weights (GPT-6 and newer). */
function supportsCacheWrites(): boolean {
  if (!currentModel) return false;
  return currentModel.hasCacheWrites || findSizing(currentModel.key, sizing)?.method === 'normalized';
}

/* ---------- tree & bubble ---------- */

const tree = buildTree(showBubble, hideBubble, toggleOffer, toggleLeaf);

/* ---------- charts (full-width row below the deployment types) ---------- */

const charts = buildCharts(
  { open: state.chartsOpen, tab: state.chartTab, scope: state.chartScope },
  (c) => {
    state.chartsOpen = c.open;
    state.chartTab = c.tab;
    state.chartScope = c.scope;
    save();
  },
  (id) => tree.highlight(id),
);
// Phones: the tree is wider than the screen and scrolls sideways, so the charts move below it at full width.
const chartsSlot = h('div', { class: 'charts-slot' });
const phone = matchMedia('(max-width: 859px)');
const placeCharts = () => (phone.matches ? chartsSlot : tree.dock).append(charts.root);
phone.addEventListener('change', placeCharts);
placeCharts();

/* ---------- configuration pane (always visible, right-hand side) ---------- */

const pane = h('aside', { class: 'config-pane', 'aria-label': 'Configuration' },
  h('div', { class: 'pane-head' }, h('h2', {}, 'Configuration')),
  funnel,
);

function updateSummary() {
  const load = state.mode === 'tpm' ? `${compactTokens(state.tpm)} TPM` : `${num(state.rpm, 0)} RPM`;
  const region = REGIONS.find(([k]) => k === state.region)?.[1] ?? (state.region || 'Select region');
  const parts = [currentModel?.name ?? (modelName(state.modelKey) || 'Select model'), region, state.currency, load];
  if (state.discount > 0) parts.push(`−${num(state.discount, 1)}%`);
  tree.setSummary(parts.join(' · '));
}

function showBubble(id: string, anchor: HTMLElement) {
  const v = views.get(id);
  const def = ALL_LEAVES.find((l) => l.id === id);
  if (!v || !def || !currentModel) return;
  const flex = id === 'batch-global' && catalog ? computePayg(currentModel, 'flex', 'global', currentWorkload()) : undefined;
  clear(bubble);
  bubble.append(renderBubble({ def, result: v.result, modelName: currentModel.name, currency: state.currency, discount: state.discount / 100, hoursPerMonth: state.hours, flex }));
  bubble.classList.add('show');
  const a = anchor.getBoundingClientRect();
  const b = bubble.getBoundingClientRect();
  const margin = 10;
  const clampTo = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
  const below = a.bottom + margin;
  const above = a.top - margin - b.height;
  let left: number;
  let top: number;
  if (below + b.height <= window.innerHeight - margin || above >= margin) {
    // Below the box, else above it, centred on the box.
    left = clampTo(a.left + a.width / 2 - b.width / 2, margin, window.innerWidth - b.width - margin);
    top = below + b.height <= window.innerHeight - margin ? below : above;
  } else {
    // Neither fits (tall bubble, box mid-screen): beside the box, so the bubble never covers it.
    const right = a.right + margin;
    left = right + b.width <= window.innerWidth - margin ? right : clampTo(a.left - margin - b.width, margin, window.innerWidth - b.width - margin);
    top = clampTo(a.top + a.height / 2 - b.height / 2, margin, window.innerHeight - b.height - margin);
  }
  bubble.style.left = `${left}px`;
  bubble.style.top = `${top}px`;
}
function hideBubble() { bubble.classList.remove('show'); }

/* ---------- compute & render ---------- */

function currentWorkload(): Workload {
  const t = workloadTpm(state.mode, {
    tpm: state.tpm, inputShare: state.inputShare / 100, rpm: state.rpm, promptTokens: state.promptTokens, responseTokens: state.responseTokens,
  });
  return {
    inputTpm: t.inputTpm,
    outputTpm: t.outputTpm,
    cacheRate: state.cacheRate / 100,
    cacheWriteRate: supportsCacheWrites() ? state.cacheWriteRate / 100 : 0,
    cacheTtl: state.cacheTtl === '12h' ? '12h' : '30m',
    avgToPeak: Math.min(1, Math.max(0, state.avgToPeak / 100)),
    hoursPerMonth: state.hours,
    context: currentModel?.hasLongContext ? state.context : 'short',
    discount: Math.min(1, Math.max(0, state.discount / 100)),
    reservation: state.reservation,
  };
}

function compute() {
  hideBubble();
  updateSummary();
  views = new Map();
  if (!catalog || !currentModel) { tree.update(views, state.currency, 0); charts.update(null); return; }
  const w = currentWorkload();
  for (const def of ALL_LEAVES) {
    const result = def.kind === 'ptu'
      ? computePtu(currentModel, def.scope, w, sizing, catalog.ptuRates)
      : computePayg(currentModel, def.offer!, def.scope, w);
    views.set(def.id, { result, cheapest: false });
  }
  // Highlight the cheapest real-time option (Batch is asynchronous).
  const candidates = [...views].filter(([id, v]) => v.result.available && !id.startsWith('batch'));
  if (candidates.length > 1) {
    const min = Math.min(...candidates.map(([, v]) => v.result.monthly));
    for (const [, v] of candidates) v.cheapest = v.result.monthly <= min + 1e-9;
  }
  tree.update(views, state.currency, w.discount, w.reservation);
  const results = new Map([...views].map(([id, v]) => [id, v.result]));
  charts.update({
    model: currentModel, workload: w, sizing, ptuRates: catalog.ptuRates, currency: state.currency,
    options: chartOptions(ALL_LEAVES, results),
  });
}

// The sources are always listed, so the header keeps its height (and the tree its position) when the
// configuration is cleared, e.g. by pressing an offer.
function renderStatus(error?: string) {
  clear(statusEl);
  statusEl.append(
    h('span', {}, 'Prices: '),
    h('a', { href: 'https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices', target: '_blank', rel: 'noreferrer' }, 'Azure Retail Prices API'),
  );
  if (error) {
    statusEl.append(' · ', h('span', { class: 'err' }, `Could not load prices: ${error}`));
  } else if (!prices) {
    statusEl.append(state.region ? ' · loading…' : ' · select a model and a region to load prices');
  } else {
    const refresh = h('button', { type: 'button', class: 'link' }, 'Refresh');
    refresh.addEventListener('click', () => void loadPrices(true));
    const region = REGIONS.find(([k]) => k === prices!.region)?.[1] ?? prices.region;
    statusEl.append(
      h('span', {}, ` · ${region} · ${prices.currency} · fetched ${new Date(prices.fetchedAt).toLocaleString('de-DE')}${prices.fromCache ? ' (cached)' : ''} · ${catalog?.models.length ?? 0} models `),
      refresh,
    );
  }
  statusEl.append(
    h('span', { class: 'sep' }, ' | '),
    h('span', { class: 'src' }, 'PTU sizing: ',
      h('a', { href: sizing.source, target: '_blank', rel: 'noreferrer' }, 'Microsoft Learn'),
      ` (page updated ${dateOnly(sizing.pageUpdatedAt)})`),
    h('span', { class: 'sep' }, ' | '),
    h('span', { class: 'src' }, 'Priority availability: ',
      h('a', { href: priorityAvailability.source, target: '_blank', rel: 'noreferrer' }, 'Microsoft Learn'),
      ` (page updated ${dateOnly(priorityAvailability.pageUpdatedAt)})`),
  );
}

function renderModelList() {
  clear(modelList);
  for (const m of allowedModels()) modelList.append(h('option', { value: m.name }));
}

const modelName = (key: string): string => (key ? availability?.names[key] ?? catalog?.byKey.get(key)?.name ?? key : '');

/* ---------- offer filter: only models and regions that exist for the selected offer ---------- */

const OFFER_LABEL: Record<string, string> = { standard: 'Standard', priority: 'Priority Processing', provisioned: 'Provisioned', batch: 'Batch' };
const SCOPE_NAME: Record<Scope, string> = { global: 'Global', datazone: 'Data Zones', regional: 'Regional' };
const ALL_SCOPES: Scope[] = ['global', 'datazone', 'regional'];

// Model keys that can be deployed with this offer (and deployment type, if one is selected) in this region,
// from the region-wide availability crawl.
function offerModelKeys(region: string, offer: string, scope: Scope | null = null): string[] {
  const a = availability?.regions[region];
  if (!a) return [];
  const scopes = scope ? [scope] : ALL_SCOPES;
  if (offer !== 'provisioned') {
    const byScope = a.offers[offer] ?? {};
    return [...new Set(scopes.flatMap((s) => byScope[s] ?? []))];
  }
  const rate = (s: string) => a.ptu.includes(s);
  return a.models.filter((key) => {
    const sz = findSizing(key, sizing);
    if (!sz || sz.method === 'unsupported') return false;
    return scopes.some((s) => (s === 'regional'
      ? !!sz.regionalMin && !!sz.regionalIncrement
      : !!sz.globalDzMin && !!sz.globalDzIncrement) && rate(s));
  });
}

function allowedModels(): { key: string; name: string }[] {
  if (!offerFilter) return (catalog?.models ?? []).map((m) => ({ key: m.key, name: m.name }));
  if (!availability) return [];
  const keys = new Set<string>();
  for (const r of state.region ? [state.region] : Object.keys(availability.regions)) {
    for (const k of offerModelKeys(r, offerFilter, scopeFilter)) keys.add(k);
  }
  return [...keys].map((key) => ({ key, name: availability!.names[key] ?? key })).sort((a, b) => a.name.localeCompare(b.name));
}

function allowedRegions(): [string, string][] {
  if (!offerFilter) return REGIONS;
  return REGIONS.filter(([id]) => {
    const keys = offerModelKeys(id, offerFilter!, scopeFilter);
    return keys.length > 0 && (!state.modelKey || keys.includes(state.modelKey));
  });
}

function renderRegionOptions() {
  const sel = inputs.get('region') as HTMLSelectElement;
  const regions = allowedRegions();
  clear(sel);
  if (!state.region) sel.append(h('option', { value: '', disabled: true }, 'Select a region…'));
  for (const [id, name] of regions) sel.append(h('option', { value: id }, name));
  sel.value = state.region;
  return regions.length;
}

function applyOfferFilter() {
  tree.setSelectedOffer(offerFilter);
  tree.setSelectedScope(offerFilter, scopeFilter);
  renderModelList();
  const regionCount = renderRegionOptions();
  if (!offerFilter) { filterNote.hidden = true; return; }
  const label = (OFFER_LABEL[offerFilter] ?? offerFilter) + (scopeFilter ? ` · ${SCOPE_NAME[scopeFilter]}` : '');
  clear(filterNote);
  if (!availability) {
    filterNote.append('Checking which models and regions offer ', h('b', {}, label), '…');
  } else {
    filterNote.append('Only ', h('b', {}, label), `: ${allowedModels().length} models · ${regionCount} regions. `,
      scopeFilter ? `Click the ${SCOPE_NAME[scopeFilter]} box to release it, or the offer box to release the filter.` : 'Click the offer box again to release the filter. Click a deployment type to narrow further.');
  }
  filterNote.hidden = false;
}

// Pressing a new filter clears the current model and region; only available ones can be picked afterwards.
function startFilter(offer: string, scope: Scope | null) {
  offerFilter = offer;
  scopeFilter = scope;
  state.modelKey = '';
  state.region = '';
  void loadPrices();
}

function filterUnavailable(): boolean {
  if (!availabilityFailed) return false;
  clear(filterNote);
  filterNote.append('Availability data could not be loaded, so the filter is unavailable.');
  filterNote.hidden = false;
  return true;
}

function toggleOffer(id: string) {
  if (offerFilter === id) {
    // Release: show everything again and bring back the previous selection unless a new one was made meanwhile.
    offerFilter = null;
    scopeFilter = null;
    if (!state.modelKey) state.modelKey = lastModel;
    if (!state.region) state.region = lastRegion;
    applyOfferFilter();
    void loadPrices();
    return;
  }
  if (!filterUnavailable()) startFilter(id, null);
}

function toggleLeaf(def: LeafDef) {
  const offer = offerIdOf(def);
  if (offerFilter === offer && scopeFilter === def.scope) {
    // Release only the deployment type; the offer filter stays and the lists widen accordingly.
    scopeFilter = null;
    applyOfferFilter();
    return;
  }
  if (!filterUnavailable()) startFilter(offer, def.scope);
}

async function loadAvailability() {
  try {
    availability = await fetchAvailability();
  } catch {
    availabilityFailed = true;
  }
  applyOfferFilter();
}

function selectModel() {
  if (!catalog || !state.modelKey) {
    currentModel = undefined;
    modelInput.value = modelName(state.modelKey);
    modelInput.title = '';
    return;
  }
  currentModel = catalog.byKey.get(state.modelKey) ?? (offerFilter ? undefined : catalog.byKey.get(DEFAULTS.modelKey) ?? catalog.models[0]);
  if (currentModel) state.modelKey = currentModel.key;
  modelInput.value = currentModel?.name ?? '';
  const sz = currentModel ? sizing.models.find((m) => m.model === currentModel!.key.replace(/-\d{4,8}$/, '')) : undefined;
  modelInput.title = sz ? `PTU sizing available (${sz.model})` : 'No PTU sizing published for this model';
}

function changed() {
  selectModel();
  syncFormVisibility();
  save();
  compute();
}

let loadSeq = 0;
async function loadPrices(refresh = false) {
  const seq = ++loadSeq;
  save();
  if (!state.region) {
    // No region selected (offer filter active): nothing to load yet.
    prices = null;
    catalog = null;
    app.classList.remove('loading');
    renderStatus();
    applyOfferFilter();
    changed();
    return;
  }
  app.classList.add('loading');
  prices = null;
  renderStatus();
  try {
    const res = await fetchPrices(state.region, state.currency, refresh);
    if (seq !== loadSeq) return;
    prices = res;
    catalog = buildCatalog(res.items, priorityAvailability);
    applyOfferFilter();
    renderStatus();
    renderDiagnostics();
  } catch (e) {
    if (seq !== loadSeq) return;
    catalog = null;
    renderStatus(e instanceof Error ? e.message : String(e));
  } finally {
    if (seq === loadSeq) app.classList.remove('loading');
  }
  if (seq === loadSeq) changed();
}

const diagnostics = h('details', { class: 'diag' });
function renderDiagnostics() {
  clear(diagnostics);
  if (!catalog) return;
  diagnostics.append(
    h('summary', {}, `Data diagnostics: ${catalog.unmatched.length} meters could not be classified`),
    h('p', {}, `${catalog.skippedCount} meters were ignored on purpose (fine-tuning, hosting, tools, images, audio, per-page pricing). Unclassified meters are listed below so nothing disappears silently.`),
    h('ul', {}, ...catalog.unmatched.slice(0, 200).map((u) => h('li', {}, `${u.productName} — ${u.skuName} (${u.reason})`))),
  );
}

/* ---------- theme ---------- */

const THEME_KEY = 'foundry-pricing-viewer.theme';
type Theme = 'dark' | 'light';
const storedTheme = localStorage.getItem(THEME_KEY);
let theme: Theme = storedTheme === 'light' || storedTheme === 'dark'
  ? storedTheme
  : window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
const themeBtn = h('button', { class: 'theme-toggle', type: 'button' });
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  themeBtn.textContent = theme === 'dark' ? '☀ Light' : '☾ Dark';
  themeBtn.title = `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`;
  themeBtn.setAttribute('aria-label', themeBtn.title);
}
themeBtn.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, theme);
  applyTheme();
});
applyTheme();

/* ---------- layout ---------- */

app.append(
  h('header', { class: 'top' },
    h('h1', { title: 'Adjust the configuration on the right. Hover a deployment type for the price details.' }, 'Foundry Model Pricing Viewer'),
    h('div', { class: 'top-right' }, h('div', { class: 'status' }, statusEl), themeBtn),
  ),
  h('div', { class: 'workspace' },
    h('section', { class: 'tree-wrap' },
      h('div', { class: 'tree-head' },
        h('p', { class: 'legend' }, h('span', { class: 'swatch' }), ' Lowest monthly cost among real-time options (Batch is asynchronous). Dashed = not published for this model/region. Hover a box for details.'),
        h('details', { class: 'notes' },
          h('summary', {}, 'Notes & data diagnostics'),
          h('div', { class: 'notes-body' },
            h('p', {}, 'Retail list prices from the official Azure Retail Prices API; the negotiated discount is applied as a flat percentage to all pay-as-you-go prices and to hourly PTU (PTU reservations stay at list price) and does not replace your EA/MCA price sheet. PTU counts follow the sizing formulas published on Microsoft Learn and should be validated with a benchmark. Cache writes are modeled for models that publish cache-write prices (GPT-6 and newer); fine-tuning and image/audio models are not modeled. SLA badges follow the offerings graphic; "US only" marks priority processing on Data Zones, which Microsoft Learn documents for Data Zone Standard (US) deployments only. Availability comes from the published meters.'),
            diagnostics,
          ),
        )),
      h('div', { class: 'tree-scroll' }, tree.root),
      chartsSlot),
    pane,
  ),
);

syncFormVisibility();
void loadPrices();
void loadAvailability();
