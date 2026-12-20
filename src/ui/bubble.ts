import type { MeterRef } from '../lib/types';
import type { PaygResult, PtuResult } from '../lib/pricing';
import { h } from './dom';
import { compactTokens, dateOnly, money, num, pct } from './format';
import type { LeafDef } from './tree';

export interface BubbleContext {
  def: LeafDef;
  result: PaygResult | PtuResult;
  modelName: string;
  currency: string;
  discount: number;
  hoursPerMonth: number;
  /** Optional extra pay-as-you-go tier (Flex) shown on the Batch Global bubble. */
  flex?: PaygResult;
}

const OFFER_TITLE: Record<string, string> = { standard: 'Standard', priority: 'Priority Processing', batch: 'Batch', provisioned: 'Provisioned' };
const SCOPE_TITLE: Record<string, string> = { global: 'Global', datazone: 'Data Zones', regional: 'Regional' };

const row = (label: string, value: string, cls = '') =>
  h('div', { class: `brow ${cls}` }, h('span', { class: 'bl' }, label), h('span', { class: 'bv' }, value));

function meterList(meters: MeterRef[], currency: string): HTMLElement {
  const seen = new Set<string>();
  const unique = meters.filter((m) => (seen.has(m.meterId) ? false : (seen.add(m.meterId), true)));
  return h('div', { class: 'meters' },
    h('div', { class: 'meters-title' }, `Source meters (${unique.length})`),
    ...unique.map((m) =>
      h('div', { class: 'meter' },
        h('div', { class: 'meter-name' }, m.meterName),
        h('div', { class: 'meter-meta' }, `${m.productName} · ${m.armRegionName} · ${money(m.retailPrice, currency, { precise: true })} per ${m.unitOfMeasure} · from ${dateOnly(m.effectiveStartDate)}`),
        h('div', { class: 'meter-meta' }, `Meter ID ${m.meterId} · SKU ${m.skuId}`),
      )),
  );
}

function paygBody(c: BubbleContext, r: PaygResult): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const l of r.lines) {
    out.push(row(`${l.label} · ${compactTokens(l.tokensPerMonth)} tokens`, `${money(l.unitPricePerMillion, c.currency, { precise: true })}/1M → ${money(l.cost, c.currency)}`));
  }
  out.push(row('List price / month', money(r.listMonthly, c.currency), 'sep'));
  if (c.discount > 0) out.push(row(`Negotiated discount (${pct(c.discount, 1)})`, `− ${money(r.listMonthly - r.monthly, c.currency)}`));
  out.push(row('Your price / month', money(r.monthly, c.currency), 'total'));
  if (r.effectivePerMillionTokens !== null) out.push(row('Blended price per 1M tokens', money(r.effectivePerMillionTokens, c.currency, { precise: true })));
  if (c.flex?.available) {
    out.push(h('div', { class: 'bnote' }, `Flex tier (Global) for the same traffic: ${money(c.flex.monthly, c.currency)} / month`));
  }
  return out;
}

function ptuBody(c: BubbleContext, r: PtuResult): HTMLElement[] {
  const out: HTMLElement[] = [];
  const sz = r.sizing!;
  out.push(row('Sizing source', `Learn · ${sz.model}${sz.version ? ` (${sz.version})` : ''}`));
  out.push(row('Input TPM per PTU', num(sz.inputTpmPerPtu, 0)));
  if (sz.method === 'ratio') out.push(row('Output-to-input ratio', `${sz.outputToInputRatio}×`));
  else out.push(row('Method', 'Normalized tokens (GPT-6 and newer)'));
  out.push(h('ul', { class: 'steps' }, ...r.steps.map((s) => h('li', {}, s))));
  out.push(row('Deployed PTUs', num(r.ptus, 0), 'total'));
  out.push(row('Rate', `${money(r.hourlyRate, c.currency, { precise: true })} / PTU / hour`));
  const sel = r.selectedPricing;
  out.push(row(`Hourly × ${num(c.hoursPerMonth, 0)} h`, money(r.hourlyMonthlyList, c.currency), sel === 'hourly' ? 'sel' : ''));
  if (r.reservation1mMonthlyList !== null) out.push(row('1-month reservation', `${money(r.reservation1mMonthlyList, c.currency)} / month`, sel === '1m' ? 'sel' : ''));
  if (r.reservation1yMonthlyList !== null) out.push(row('1-year reservation', `${money(r.reservation1yMonthlyList, c.currency)} / month`, sel === '1y' ? 'sel' : ''));
  out.push(row('List price / month', money(r.listMonthly, c.currency), 'sep'));
  if (c.discount > 0) {
    out.push(sel === 'hourly'
      ? row(`Negotiated discount (${pct(c.discount, 1)})`, `− ${money(r.listMonthly - r.monthly, c.currency)}`)
      : row('Negotiated discount', 'not applied to reservations'));
  }
  out.push(row('Your price / month', money(r.monthly, c.currency), 'total'));
  if (r.breakEvenAvgToPeak !== null) {
    const be = r.breakEvenAvgToPeak;
    out.push(h('div', { class: 'bnote' },
      be <= 1
        ? `Cheaper than Standard (${SCOPE_TITLE[c.def.scope]}) when average load is above ${pct(be, 0)} of peak.`
        : `Not cheaper than Standard (${SCOPE_TITLE[c.def.scope]}) even at 100% of peak load (needs ${pct(be, 0)}).`));
  }
  return out;
}

export function renderBubble(c: BubbleContext): HTMLElement {
  const offer = c.def.id.startsWith('provisioned') ? 'provisioned' : (c.def.offer ?? 'standard');
  const body: HTMLElement[] = [];
  if (!c.result.available) {
    body.push(h('div', { class: 'bnote warn' }, c.result.reason ?? 'Not available'));
    if (c.flex?.available) body.push(h('div', { class: 'bnote' }, `Flex tier (Global) is published instead: ${money(c.flex.monthly, c.currency)} / month for the same traffic.`));
  } else if (c.result.kind === 'payg') {
    body.push(...paygBody(c, c.result));
  } else {
    body.push(...ptuBody(c, c.result));
  }
  for (const w of c.result.warnings) body.push(h('div', { class: 'bnote warn' }, w));
  if (c.result.available) body.push(meterList(c.result.meters, c.currency));

  return h('div', { class: 'bubble-inner' },
    h('div', { class: 'bubble-title' }, `${OFFER_TITLE[offer]} · ${SCOPE_TITLE[c.def.scope]}`),
    h('div', { class: 'bubble-sub' }, c.modelName),
    ...body,
  );
}
