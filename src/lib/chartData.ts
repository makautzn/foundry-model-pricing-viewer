import {
  computePayg, computePtu, monthlyTokens, priceFor, type CatalogModel, type CostLine, type PaygResult, type PtuResult, type Workload,
} from './pricing';
import type { Direction, Offer, PtuRate, PtuSizingFile, Scope } from './types';

/** Data for the charts in the configuration pane: pure functions on top of the cost engine. */

export type OfferId = 'standard' | 'priority' | 'provisioned' | 'batch';
export type PtuPricing = 'hourly' | '1m' | '1y';

/** The fields of a tree leaf definition that the charts need. */
export interface ChartOptionDef {
  id: string;
  kind: 'payg' | 'ptu';
  offer?: Offer;
  scope: Scope;
}

export interface ChartOption {
  /** Id of the matching box in the tree. */
  id: string;
  offer: OfferId;
  scope: Scope;
  /** Batch is asynchronous, so it never counts as the cheapest option. */
  async: boolean;
  result: PaygResult | PtuResult;
}

export interface ChartInput {
  model: CatalogModel;
  workload: Workload;
  sizing: PtuSizingFile;
  ptuRates: Partial<Record<Scope, PtuRate>>;
  /** Available deployment types in tree order. */
  options: ChartOption[];
}

const M = 1_000_000;
const PAYG_OFFERS: readonly string[] = ['standard', 'priority', 'batch'];

/** The available deployment types, in the order of the definitions. */
export function chartOptions(defs: readonly ChartOptionDef[], results: ReadonlyMap<string, PaygResult | PtuResult>): ChartOption[] {
  const out: ChartOption[] = [];
  for (const d of defs) {
    const result = results.get(d.id);
    if (!result?.available) continue;
    if (d.kind === 'payg' && !PAYG_OFFERS.includes(d.offer ?? '')) continue;
    const offer = (d.kind === 'ptu' ? 'provisioned' : d.offer) as OfferId;
    out.push({ id: d.id, offer, scope: d.scope, async: offer === 'batch', result });
  }
  return out;
}

/* ---------- A: your price per 1M tokens ---------- */

export interface PerMillionRow {
  option: ChartOption;
  monthly: number;
  perMillion: number;
  /** Lowest monthly price among the real-time options (the rule the tree uses). */
  cheapest: boolean;
}

/** Monthly price ÷ tokens processed per month, cheapest first. Every option processes the same tokens. */
export function pricePerMillion(input: ChartInput): { tokensPerMonth: number; rows: PerMillionRow[] } {
  const t = monthlyTokens(input.workload);
  const tokens = t.input + t.output;
  if (!(tokens > 0)) return { tokensPerMonth: 0, rows: [] };
  const rows = input.options
    .map((option) => ({ option, monthly: option.result.monthly, perMillion: option.result.monthly / (tokens / M), cheapest: false }))
    .sort((a, b) => a.perMillion - b.perMillion);
  const realtime = rows.filter((r) => !r.option.async);
  if (realtime.length > 1) {
    const min = Math.min(...realtime.map((r) => r.monthly));
    for (const r of realtime) r.cheapest = r.monthly <= min + 1e-9;
  }
  return { tokensPerMonth: tokens, rows };
}

/* ---------- Provisioned pricing terms (used by B, C and E) ---------- */

export interface PtuTermValue {
  pricing: PtuPricing;
  /** Monthly cost; null where no reservation is published. */
  monthly: number | null;
  /** The pricing the tree uses. */
  selected: boolean;
}

/** Hourly at your price (the discount applies) and the reservations at list price. */
export function ptuTermValues(r: PtuResult, discount: number): PtuTermValue[] {
  return [
    { pricing: 'hourly', monthly: r.hourlyMonthlyList * (1 - discount), selected: r.selectedPricing === 'hourly' },
    { pricing: '1m', monthly: r.reservation1mMonthlyList, selected: r.selectedPricing === '1m' },
    { pricing: '1y', monthly: r.reservation1yMonthlyList, selected: r.selectedPricing === '1y' },
  ];
}

/* ---------- B: monthly cost by average load ---------- */

export interface LoadLine {
  /** The option id, plus the pricing for Provisioned. */
  key: string;
  option: ChartOption;
  pricing?: PtuPricing;
  selected: boolean;
  /** Monthly cost at 0 % average load. */
  base: number;
  /** Monthly cost added between 0 % and 100 % average load. */
  slope: number;
}

export interface LoadBreakEven {
  key: string;
  pricing: PtuPricing;
  /** Average load (share of peak) at which Standard costs as much as this PTU pricing; above 1 = not within 0–100 %. */
  load: number;
  monthly: number;
}

export interface LoadChart {
  lines: LoadLine[];
  breakEvens: LoadBreakEven[];
  currentLoad: number;
  maxMonthly: number;
}

/** Pay-as-you-go grows with the average load; Provisioned is flat, because deployed PTUs are billed whether used or not. */
export function costVsLoad(input: ChartInput, scope: Scope): LoadChart {
  const w = input.workload;
  const lines: LoadLine[] = [];
  for (const option of input.options) {
    if (option.scope !== scope) continue;
    const r = option.result;
    if (r.kind === 'payg') {
      const peak = computePayg(input.model, option.offer as Offer, scope, { ...w, avgToPeak: 1 });
      lines.push({ key: option.id, option, selected: true, base: 0, slope: peak.monthly });
    } else {
      for (const t of ptuTermValues(r, w.discount)) {
        if (t.monthly !== null) lines.push({ key: `${option.id}:${t.pricing}`, option, pricing: t.pricing, selected: t.selected, base: t.monthly, slope: 0 });
      }
    }
  }
  const standard = lines.find((l) => l.option.offer === 'standard');
  const breakEvens: LoadBreakEven[] = [];
  if (standard && standard.slope > 0) {
    for (const l of lines) {
      if (l.pricing) breakEvens.push({ key: l.key, pricing: l.pricing, load: l.base / standard.slope, monthly: l.base });
    }
  }
  return { lines, breakEvens, currentLoad: w.avgToPeak, maxMonthly: Math.max(0, ...lines.map((l) => l.base + l.slope)) };
}

/* ---------- C: monthly cost by peak volume ---------- */

export interface VolumePoint {
  tpm: number;
  monthly: number;
  ptus?: number;
}

export interface VolumeLine {
  key: string;
  option: ChartOption;
  pricing?: PtuPricing;
  selected: boolean;
  points: VolumePoint[];
}

export interface VolumeCrossing {
  key: string;
  pricing: PtuPricing;
  /** Peak TPM from which this PTU pricing stays at or below Standard up to the end of the range. */
  tpm: number;
  monthly: number;
  /** True when it is cheaper across the whole range. */
  fromStart: boolean;
}

export interface VolumeChart {
  lines: VolumeLine[];
  crossings: VolumeCrossing[];
  currentTpm: number;
  minTpm: number;
  maxTpm: number;
}

/**
 * Scales the peak workload from current ÷ span to current × span (log-spaced samples), keeping the input/output mix,
 * cache rate, average load and hours. Pay-as-you-go grows in proportion; Provisioned steps with the minimum and the increment.
 */
export function costVsVolume(input: ChartInput, scope: Scope, samples = 200, span = 100): VolumeChart | null {
  const w = input.workload;
  const current = w.inputTpm + w.outputTpm;
  if (!(current > 0) || samples < 2 || !(span > 1)) return null;
  const minTpm = current / span;
  const maxTpm = current * span;
  // With an odd sample count the middle sample is exactly the current peak.
  const mid = (samples - 1) / 2;
  const tpms = Array.from({ length: samples }, (_, i) => (i === mid ? current : minTpm * (span * span) ** (i / (samples - 1))));
  const at = (tpm: number): Workload => ({ ...w, inputTpm: (w.inputTpm * tpm) / current, outputTpm: (w.outputTpm * tpm) / current });

  const lines: VolumeLine[] = [];
  for (const option of input.options) {
    if (option.scope !== scope) continue;
    if (option.result.kind === 'payg') {
      const offer = option.offer as Offer;
      lines.push({ key: option.id, option, selected: true, points: tpms.map((tpm) => ({ tpm, monthly: computePayg(input.model, offer, scope, at(tpm)).monthly })) });
      continue;
    }
    const results = tpms.map((tpm) => computePtu(input.model, scope, at(tpm), input.sizing, input.ptuRates));
    ptuTermValues(option.result, w.discount).forEach((t, i) => {
      if (t.monthly === null) return;
      const points = results.map((r, j) => ({ tpm: tpms[j], monthly: ptuTermValues(r, w.discount)[i].monthly ?? 0, ptus: r.ptus }));
      lines.push({ key: `${option.id}:${t.pricing}`, option, pricing: t.pricing, selected: t.selected, points });
    });
  }

  const standard = lines.find((l) => l.option.offer === 'standard');
  const crossings: VolumeCrossing[] = [];
  if (standard) {
    for (const l of lines) {
      if (!l.pricing) continue;
      const cheaper = (j: number) => standard.points[j].monthly > 0 && l.points[j].monthly <= standard.points[j].monthly;
      let i = l.points.length;
      while (i > 0 && cheaper(i - 1)) i--;
      if (i < l.points.length) crossings.push({ key: l.key, pricing: l.pricing, tpm: l.points[i].tpm, monthly: l.points[i].monthly, fromStart: i === 0 });
    }
  }
  return { lines, crossings, currentTpm: current, minTpm, maxTpm };
}

/* ---------- D: what the monthly price is made of ---------- */

export interface BreakdownSegment {
  kind: CostLine['kind'] | 'ptu';
  /** Part of your price (after the discount). */
  value: number;
}

export interface BreakdownRow {
  option: ChartOption;
  segments: BreakdownSegment[];
  /** Negotiated discount in money: list price − your price. */
  discount: number;
  list: number;
  monthly: number;
}

export function costBreakdown(input: ChartInput): BreakdownRow[] {
  const d = input.workload.discount;
  return input.options.map((option) => {
    const r = option.result;
    const segments: BreakdownSegment[] = r.kind === 'payg'
      ? r.lines.map((l) => ({ kind: l.kind, value: l.cost * (1 - d) }))
      : [{ kind: 'ptu', value: r.monthly }];
    return { option, segments, discount: r.listMonthly - r.monthly, list: r.listMonthly, monthly: r.monthly };
  });
}

/* ---------- E: Provisioned hourly vs. reservations ---------- */

export interface PtuTerm extends PtuTermValue {
  /** Saving versus hourly at your price (negative when the reservation costs more); null for hourly or when not published. */
  savings: number | null;
}

export interface PtuTermsRow {
  option: ChartOption;
  ptus: number;
  hourlyRate: number;
  terms: PtuTerm[];
}

export function ptuTerms(input: ChartInput): PtuTermsRow[] {
  const rows: PtuTermsRow[] = [];
  for (const option of input.options) {
    const r = option.result;
    if (r.kind !== 'ptu') continue;
    const values = ptuTermValues(r, input.workload.discount);
    const hourly = values[0].monthly ?? 0;
    rows.push({
      option,
      ptus: r.ptus,
      hourlyRate: r.hourlyRate,
      terms: values.map((t) => ({ ...t, savings: t.pricing === 'hourly' || t.monthly === null || !(hourly > 0) ? null : 1 - t.monthly / hourly })),
    });
  }
  return rows;
}

/* ---------- F: Retail list prices ---------- */

export interface UnitPriceRow {
  option: ChartOption;
  input: number | null;
  cachedInput: number | null;
  /** Cache-write price for the workload's cache retention; null when the model publishes none for this option. */
  cacheWrite: number | null;
  output: number | null;
}

/** List price per 1M tokens (before the discount) for the workload's context tier. */
export function listUnitPrices(input: ChartInput): UnitPriceRow[] {
  const rows: UnitPriceRow[] = [];
  for (const option of input.options) {
    if (option.result.kind !== 'payg') continue;
    const offer = option.offer as Offer;
    const p = (d: Direction) => priceFor(input.model, offer, option.scope, d, input.workload.context)?.pricePerMillion ?? null;
    const write = p(input.workload.cacheTtl === '12h' ? 'cacheWrite12h' : 'cacheWrite30m');
    rows.push({ option, input: p('input'), cachedInput: p('cachedInput'), cacheWrite: write, output: p('output') });
  }
  return rows;
}
