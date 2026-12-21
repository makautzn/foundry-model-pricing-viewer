import { parseRetailItems } from './meterParser';
import type {
  ContextTier, Direction, MeterRef, ModelSizing, Offer, ParseResult, PriorityAvailabilityFile, PtuRate, PtuSizingFile, RetailItem, Scope, TokenPrice,
} from './types';

export interface CatalogModel {
  key: string;
  name: string;
  hasLongContext: boolean;
  /** Publishes cache-write prices (GPT-6 and newer), so cache writes are billed and sized separately. */
  hasCacheWrites: boolean;
  offers: Set<Offer>;
  prices: TokenPrice[];
}

export interface Catalog {
  models: CatalogModel[];
  byKey: Map<string, CatalogModel>;
  ptuRates: Partial<Record<Scope, PtuRate>>;
  unmatched: ParseResult['unmatched'];
  skippedCount: number;
}

export function buildCatalog(items: RetailItem[], priority?: PriorityAvailabilityFile): Catalog {
  const parsed = parseRetailItems(items, priority);
  const byKey = new Map<string, CatalogModel>();
  for (const p of parsed.prices) {
    let m = byKey.get(p.modelKey);
    if (!m) byKey.set(p.modelKey, (m = { key: p.modelKey, name: p.modelName, hasLongContext: false, hasCacheWrites: false, offers: new Set(), prices: [] }));
    m.prices.push(p);
    m.offers.add(p.offer);
    if (p.context === 'long') m.hasLongContext = true;
    if (p.direction === 'cacheWrite30m' || p.direction === 'cacheWrite12h') m.hasCacheWrites = true;
  }
  // A model needs at least an input price to be priceable.
  const models = [...byKey.values()]
    .filter((m) => m.prices.some((p) => p.direction === 'input'))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { models, byKey, ptuRates: parsed.ptuRates, unmatched: parsed.unmatched, skippedCount: parsed.skippedCount };
}

export function priceFor(model: CatalogModel, offer: Offer, scope: Scope, direction: Direction, context: ContextTier): TokenPrice | undefined {
  const find = (c: ContextTier) =>
    model.prices.find((p) => p.offer === offer && p.scope === scope && p.direction === direction && p.context === c);
  return find(context) ?? (context === 'long' ? find('short') : undefined);
}

/** Matches a retail model key to a model published in the Learn PTU sizing tables. */
export function findSizing(modelKey: string, sizing: PtuSizingFile): ModelSizing | undefined {
  const bare = modelKey.replace(/-\d{4,8}$/, '');
  const candidates = [modelKey, bare, `${bare}-instruct`];
  for (const c of candidates) {
    const hit = sizing.models.find((m) => m.model === c);
    if (hit) return hit;
  }
  return undefined;
}

export type CacheTtl = '30m' | '12h';

export interface Workload {
  inputTpm: number;
  outputTpm: number;
  /** Share of input tokens served from the prompt cache, 0..1. */
  cacheRate: number;
  /** Share of input tokens written to the prompt cache, 0..1 (GPT-6 and newer bill and size these separately). */
  cacheWriteRate: number;
  /** Retention of the cache writes: 30 minutes or 12 hours (priced and weighted differently). */
  cacheTtl: CacheTtl;
  /** Average load as a share of the peak load, 0..1 (affects pay-as-you-go cost, not PTU sizing). */
  avgToPeak: number;
  hoursPerMonth: number;
  context: ContextTier;
  /** Negotiated discount, 0..1. Applies to all pay-as-you-go prices and hourly PTU, not to PTU reservations. */
  discount: number;
  reservation: 'none' | '1m' | '1y';
}

export interface CostLine {
  kind: 'input' | 'cachedInput' | 'cacheWrite' | 'output';
  label: string;
  tokensPerMonth: number;
  unitPricePerMillion: number;
  cost: number;
}

export interface PaygResult {
  kind: 'payg';
  available: boolean;
  reason?: string;
  listMonthly: number;
  monthly: number;
  lines: CostLine[];
  meters: MeterRef[];
  warnings: string[];
  effectivePerMillionTokens: number | null;
}

export interface PtuResult {
  kind: 'ptu';
  available: boolean;
  reason?: string;
  sizing?: ModelSizing;
  normalizedTpm: number;
  rawPtus: number;
  ptus: number;
  minimum: number;
  increment: number;
  hourlyRate: number;
  rateMeter?: MeterRef;
  /** Monthly list cost at hourly pay-as-you-go PTU rates. */
  hourlyMonthlyList: number;
  reservation1mMonthlyList: number | null;
  reservation1yMonthlyList: number | null;
  selectedPricing: 'hourly' | '1m' | '1y';
  listMonthly: number;
  monthly: number;
  steps: string[];
  warnings: string[];
  /** Average-to-peak load above which this PTU deployment is cheaper than Standard of the same scope. */
  breakEvenAvgToPeak: number | null;
  standardAtPeakMonthly: number | null;
  meters: MeterRef[];
}

const MIN_PER_HOUR = 60;
const M = 1_000_000;

/** Tokens billed per month by pay-as-you-go: peak TPM × average load × minutes per month. */
export function monthlyTokens(w: Workload): { input: number; output: number } {
  const minutes = w.hoursPerMonth * MIN_PER_HOUR;
  return { input: w.inputTpm * w.avgToPeak * minutes, output: w.outputTpm * w.avgToPeak * minutes };
}

export const TTL_NAME: Record<CacheTtl, string> = { '30m': '30 min', '12h': '12 h' };
const pctText = (v: number) => `${(v * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })}%`;

/**
 * Splits the input tokens into cache reads, cache writes and the rest (shares of 0..1). Each token counts in one
 * category only, so the writes are capped at what the reads leave over.
 */
export function inputShares(w: Workload): { cached: number; written: number; fresh: number; warning?: string } {
  const cached = Math.min(1, Math.max(0, w.cacheRate));
  const wanted = Math.min(1, Math.max(0, w.cacheWriteRate));
  const written = Math.min(wanted, 1 - cached);
  return {
    cached,
    written,
    fresh: Math.max(0, 1 - cached - written),
    warning: written < wanted - 1e-9 ? `Cache reads and writes exceed 100% of input; cache writes counted as ${pctText(written)}.` : undefined,
  };
}

export function computePayg(model: CatalogModel, offer: Offer, scope: Scope, w: Workload): PaygResult {
  const warnings: string[] = [];
  const empty = (reason: string): PaygResult => ({
    kind: 'payg', available: false, reason, listMonthly: 0, monthly: 0, lines: [], meters: [], warnings, effectivePerMillionTokens: null,
  });

  const inPrice = priceFor(model, offer, scope, 'input', w.context);
  const outPrice = priceFor(model, offer, scope, 'output', w.context);
  if (!inPrice) return empty('No price published for this combination');
  if (!outPrice && w.outputTpm > 0) return empty('No output price published for this combination');
  if (w.context === 'long' && inPrice.context === 'short') warnings.push('No long-context price published; short-context prices used.');

  const cachedPrice = priceFor(model, offer, scope, 'cachedInput', w.context);
  const { input: inTok, output: outTok } = monthlyTokens(w);
  const share = inputShares(w);
  if (share.warning) warnings.push(share.warning);
  const cachedTok = inTok * share.cached;
  const writeTok = inTok * share.written;
  const freshTok = inTok * share.fresh;

  const lines: CostLine[] = [];
  const meters: MeterRef[] = [inPrice.meter];
  const split = share.cached > 0 || share.written > 0;
  lines.push({ kind: 'input', label: split ? 'Input (uncached)' : 'Input', tokensPerMonth: freshTok, unitPricePerMillion: inPrice.pricePerMillion, cost: (freshTok / M) * inPrice.pricePerMillion });
  if (cachedTok > 0) {
    const cp = cachedPrice?.pricePerMillion ?? inPrice.pricePerMillion;
    if (!cachedPrice) warnings.push('No cached-input price published; cached tokens billed at the full input price.');
    else meters.push(cachedPrice.meter);
    lines.push({ kind: 'cachedInput', label: 'Input (cached)', tokensPerMonth: cachedTok, unitPricePerMillion: cp, cost: (cachedTok / M) * cp });
  }
  if (writeTok > 0) {
    const writePrice = priceFor(model, offer, scope, w.cacheTtl === '12h' ? 'cacheWrite12h' : 'cacheWrite30m', w.context);
    const wp = writePrice?.pricePerMillion ?? inPrice.pricePerMillion;
    if (!writePrice) warnings.push(`No ${TTL_NAME[w.cacheTtl]} cache-write price published; cache writes billed at the input price.`);
    else meters.push(writePrice.meter);
    lines.push({ kind: 'cacheWrite', label: `Cache writes (${TTL_NAME[w.cacheTtl]})`, tokensPerMonth: writeTok, unitPricePerMillion: wp, cost: (writeTok / M) * wp });
  }
  if (outPrice) {
    meters.push(outPrice.meter);
    lines.push({ kind: 'output', label: 'Output', tokensPerMonth: outTok, unitPricePerMillion: outPrice.pricePerMillion, cost: (outTok / M) * outPrice.pricePerMillion });
  }
  const listMonthly = lines.reduce((s, l) => s + l.cost, 0);
  const totalTok = inTok + outTok;
  // The negotiated discount applies to every pay-as-you-go offer (and to hourly PTU), not to PTU reservations.
  const monthly = listMonthly * (1 - w.discount);
  return {
    kind: 'payg',
    available: true,
    listMonthly,
    monthly,
    lines,
    meters,
    warnings,
    effectivePerMillionTokens: totalTok > 0 ? monthly / (totalTok / M) : null,
  };
}

export function ptuRequirement(sizing: ModelSizing, w: Workload): { normalizedTpm: number; rawPtus: number; steps: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const steps: string[] = [];
  const fmt = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 4 });
  if (sizing.method === 'normalized' && sizing.weights) {
    const wt = sizing.weights;
    const long = w.context === 'long';
    const wIn = long ? wt.longInput : wt.shortInput;
    const wCd = long ? wt.longCachedInput : wt.shortCachedInput;
    const wWr = w.cacheTtl === '12h' ? (long ? wt.longCacheWrite12h : wt.shortCacheWrite12h) : (long ? wt.longCacheWrite30m : wt.shortCacheWrite30m);
    const wOut = long ? wt.longOutput : wt.shortOutput;
    const share = inputShares(w);
    if (share.warning) warnings.push(share.warning);
    const fresh = w.inputTpm * share.fresh;
    const cached = w.inputTpm * share.cached;
    const written = w.inputTpm * share.written;
    const normalized = fresh * wIn + cached * wCd + written * wWr + w.outputTpm * wOut;
    const writeTerm = written > 0 ? ` + cache writes (${TTL_NAME[w.cacheTtl]}) ${fmt(written)} × ${fmt(wWr)}` : '';
    steps.push(`Normalized TPM = uncached input ${fmt(fresh)} × ${fmt(wIn)} + cached input ${fmt(cached)} × ${fmt(wCd)}${writeTerm} + output ${fmt(w.outputTpm)} × ${fmt(wOut)} = ${fmt(normalized)}`);
    steps.push(`Raw PTUs = ${fmt(normalized)} ÷ ${fmt(sizing.inputTpmPerPtu)} TPM per PTU = ${fmt(normalized / sizing.inputTpmPerPtu)}`);
    return { normalizedTpm: normalized, rawPtus: normalized / sizing.inputTpmPerPtu, steps, warnings };
  }
  // Older models have no cache-write category: cache writes are ordinary uncached input, and cached tokens are deducted entirely.
  const ratio = sizing.outputToInputRatio ?? 1;
  const fresh = w.inputTpm * (1 - w.cacheRate);
  const normalized = fresh + ratio * w.outputTpm;
  steps.push(`Normalized TPM = input ${fmt(w.inputTpm)} × (1 − ${fmt(w.cacheRate * 100)}% cache) + ${fmt(ratio)} × output ${fmt(w.outputTpm)} = ${fmt(normalized)}`);
  steps.push(`Raw PTUs = ${fmt(normalized)} ÷ ${fmt(sizing.inputTpmPerPtu)} TPM per PTU = ${fmt(normalized / sizing.inputTpmPerPtu)}`);
  return { normalizedTpm: normalized, rawPtus: normalized / sizing.inputTpmPerPtu, steps, warnings };
}

export function roundPtus(raw: number, min: number, increment: number): number {
  if (raw <= 0) return min;
  const eps = 1e-9;
  return Math.max(min, Math.ceil(raw / increment - eps) * increment);
}

export function computePtu(
  model: CatalogModel,
  scope: Scope,
  w: Workload,
  sizingFile: PtuSizingFile,
  rates: Partial<Record<Scope, PtuRate>>,
): PtuResult {
  const base: PtuResult = {
    kind: 'ptu', available: false, normalizedTpm: 0, rawPtus: 0, ptus: 0, minimum: 0, increment: 0, hourlyRate: 0,
    hourlyMonthlyList: 0, reservation1mMonthlyList: null, reservation1yMonthlyList: null, selectedPricing: 'hourly',
    listMonthly: 0, monthly: 0, steps: [], warnings: [], breakEvenAvgToPeak: null, standardAtPeakMonthly: null, meters: [],
  };
  const sizing = findSizing(model.key, sizingFile);
  if (!sizing) return { ...base, reason: 'No PTU sizing published on Microsoft Learn for this model' };
  base.sizing = sizing;
  if (sizing.method === 'unsupported') return { ...base, reason: sizing.note ?? 'PTU sizing for this model is not supported by this tool' };

  const regional = scope === 'regional';
  const min = regional ? sizing.regionalMin : sizing.globalDzMin;
  const inc = regional ? sizing.regionalIncrement : sizing.globalDzIncrement;
  if (!min || !inc) return { ...base, reason: 'Regional provisioned deployment is not offered for this model' };
  const rate = rates[scope];
  if (!rate?.hourly) return { ...base, reason: 'No PTU price published for this deployment type in the selected region' };

  const req = ptuRequirement(sizing, w);
  const ptus = roundPtus(req.rawPtus, min, inc);
  const steps = [...req.steps, `Deployed PTUs = round up to increment of ${inc}, minimum ${min} → ${ptus}`];

  const hourlyMonthlyList = ptus * rate.hourly.price * w.hoursPerMonth;
  const r1m = rate.reservation1m ? ptus * rate.reservation1m.price : null;
  const r1y = rate.reservation1y ? (ptus * rate.reservation1y.price) / 12 : null;

  let selected: PtuResult['selectedPricing'] = 'hourly';
  let list = hourlyMonthlyList;
  const meters = [rate.hourly.meter];
  const warnings = [...req.warnings];
  if (w.reservation === '1m' || w.reservation === '1y') {
    const r = w.reservation === '1m' ? rate.reservation1m : rate.reservation1y;
    const v = w.reservation === '1m' ? r1m : r1y;
    if (r && v !== null) { selected = w.reservation; list = v; meters.push(r.meter); }
    else warnings.push('Reservation price not published for this deployment type; hourly PTU price used.');
  }

  // Break-even versus Standard of the same scope at your price (discount included), sized on the same peak volume.
  const std = computePayg(model, 'standard', scope, { ...w, avgToPeak: 1 });
  const standardAtPeak = std.available ? std.monthly : null;
  // The negotiated discount applies to hourly PTU, not to PTU reservations.
  const monthly = list * (1 - (selected === 'hourly' ? w.discount : 0));
  const breakEven = standardAtPeak && standardAtPeak > 0 ? monthly / standardAtPeak : null;

  return {
    ...base,
    available: true,
    normalizedTpm: req.normalizedTpm,
    rawPtus: req.rawPtus,
    ptus,
    minimum: min,
    increment: inc,
    hourlyRate: rate.hourly.price,
    rateMeter: rate.hourly.meter,
    hourlyMonthlyList,
    reservation1mMonthlyList: r1m,
    reservation1yMonthlyList: r1y,
    selectedPricing: selected,
    listMonthly: list,
    monthly,
    steps,
    warnings,
    breakEvenAvgToPeak: breakEven,
    standardAtPeakMonthly: standardAtPeak,
    meters,
  };
}

/** Derives peak input/output TPM from either a TPM + split or RPM + token sizes. */
export function workloadTpm(mode: 'tpm' | 'rpm', p: { tpm: number; inputShare: number; rpm: number; promptTokens: number; responseTokens: number }) {
  if (mode === 'rpm') return { inputTpm: p.rpm * p.promptTokens, outputTpm: p.rpm * p.responseTokens };
  return { inputTpm: p.tpm * p.inputShare, outputTpm: p.tpm * (1 - p.inputShare) };
}
