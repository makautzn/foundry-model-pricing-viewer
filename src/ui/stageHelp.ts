import { h } from './dom';

export type StageId = 1 | 2 | 3 | 4;

interface StageHelp {
  title: string;
  /** What this section decides, in one sentence. */
  summary: string;
  items: { term: string; text: string }[];
}

/** Explains how each configuration section feeds the cost engine in src/lib/pricing.ts. */
const STAGE_HELP: Record<StageId, StageHelp> = {
  1: {
    title: 'Model & region',
    summary: 'Chooses the price list that every deployment type is calculated from.',
    items: [
      { term: 'Model', text: 'sets the per-1M-token rates (input, cached input, output) and, for Provisioned, the PTU sizing values from Microsoft Learn (TPM per PTU, minimum, increment).' },
      { term: 'Region', text: 'Global, Data Zone and Regional meters are priced per region. A deployment type shows n/a when it is not offered for the model in this region.' },
      { term: 'Currency', text: 'the currency requested from the Azure Retail Prices API. Non-USD amounts are indicative.' },
    ],
  },
  2: {
    title: 'Expected peak workload',
    summary: 'Decides how many tokens you pay for and how many PTUs you need.',
    items: [
      { term: 'Peak TPM or RPM', text: 'the busiest minute of your workload. Pay-as-you-go cost scales with it, and Provisioned capacity is sized on it.' },
      { term: 'Input share, prompt and response size', text: 'split the peak into input and output tokens. Output usually costs more per token and weighs more in PTU sizing.' },
      { term: 'Prompt cache rate', text: 'share of input tokens served from cache (cache reads). They are billed at the cached-input rate and count less (or not at all) toward PTU sizing.' },
      { term: 'Cache writes and retention', text: 'GPT-6 and newer only: share of input tokens written to the prompt cache, for example at a cache breakpoint. They are billed at the cache-write price (30-minute or 12-hour retention) and weigh 1.25× or 2.5× an input token in PTU sizing (twice that for long context). Reads and writes together are capped at 100 % of input.' },
    ],
  },
  3: {
    title: 'Load profile & terms',
    summary: 'Decides how long and how steadily the workload runs, and how PTUs are bought.',
    items: [
      { term: 'Average load vs. peak', text: 'pay-as-you-go bills only the tokens you actually use (peak × average). Provisioned is billed per deployed PTU-hour however much you use, so a low average load favours pay-as-you-go.' },
      { term: 'Hours per month', text: 'how long the workload runs (730 = always on). Scales pay-as-you-go tokens and hourly PTU charges.' },
      { term: 'Context tier', text: 'shown only for models with long-context prices. Switches to the long-context rates and PTU weights.' },
      { term: 'PTU reservation', text: 'replaces the hourly PTU rate with the 1-month or 1-year reservation price, charged as a flat monthly amount regardless of hours. The negotiated discount does not apply to reservations. Provisioned only.' },
    ],
  },
  4: {
    title: 'Negotiated Azure discount',
    summary: 'Lowers all pay-as-you-go prices and the hourly Provisioned (PTU) price; PTU reservations stay at list.',
    items: [
      { term: 'Discount off list price', text: 'deducted from every pay-as-you-go price (Standard, Priority Processing, Batch) and from hourly PTU prices: your price = list price × (1 − discount). PTU reservations (1 month / 1 year) are shown at list price.' },
      { term: 'Effect on the comparison', text: 'pay-as-you-go and hourly PTU shrink by the same percentage, so their ranking and the break-even load of hourly Provisioned versus Standard stay the same. PTU reservations stay at list price, so a higher discount makes them relatively more expensive. Token volumes and PTU counts do not change.' },
      { term: 'Not a price sheet', text: 'it is a flat percentage on the Retail list prices and does not replace your EA/MCA price sheet.' },
    ],
  },
};

const tips: HTMLElement[] = [];
let active: { tip: HTMLElement; anchor: HTMLElement } | null = null;
const hideAll = () => {
  tips.forEach((t) => t.classList.remove('show'));
  active = null;
};
// The page or the pane can scroll (or resize) while a tip is open: keep it attached to its header.
const reposition = () => { if (active) place(active.tip, active.anchor); };
window.addEventListener('scroll', reposition, true);
window.addEventListener('resize', reposition);

function renderTip(n: StageId, help: StageHelp): HTMLElement {
  return h('div', { class: 'stage-tip', id: `stage-tip-${n}`, role: 'tooltip' },
    h('div', { class: 'tip-title' }, h('b', {}, String(n)), help.title),
    h('p', { class: 'tip-summary' }, help.summary),
    h('ul', { class: 'tip-list' },
      ...help.items.map((i) => h('li', {}, h('strong', {}, i.term), ' – ', i.text))),
  );
}

function place(tip: HTMLElement, anchor: HTMLElement) {
  const margin = 10;
  const a = anchor.getBoundingClientRect();
  const pane = anchor.closest('.config-pane')?.getBoundingClientRect() ?? a;
  const t = tip.getBoundingClientRect();
  let left = pane.left - t.width - margin;
  let top: number;
  if (left >= margin) {
    // Prefer the free space left of the configuration pane so the inputs stay visible while reading.
    top = Math.min(Math.max(margin, a.top - 8), window.innerHeight - t.height - margin);
  } else {
    left = Math.min(Math.max(margin, a.left), window.innerWidth - t.width - margin);
    top = a.bottom + margin;
    if (top + t.height > window.innerHeight - margin) top = Math.max(margin, a.top - t.height - margin);
  }
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

/** The numbered section header; hovering or focusing it explains how the section influences the final price. */
export function stageTitle(n: StageId): HTMLElement {
  const help = STAGE_HELP[n];
  const tip = renderTip(n, help);
  document.body.append(tip);
  tips.push(tip);
  const title = h('div', {
    class: 'stage-title', tabindex: 0, role: 'group', 'aria-label': help.title, 'aria-describedby': tip.id,
  }, h('b', {}, String(n)), help.title);
  const show = () => { hideAll(); tip.classList.add('show'); active = { tip, anchor: title }; place(tip, title); };
  title.addEventListener('mouseenter', show);
  title.addEventListener('focus', show);
  title.addEventListener('mouseleave', hideAll);
  title.addEventListener('blur', hideAll);
  title.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideAll(); });
  return title;
}
