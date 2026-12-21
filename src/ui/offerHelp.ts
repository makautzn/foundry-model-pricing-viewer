import { h } from './dom';

interface OfferHelp {
  title: string;
  summary: string;
  items: { term: string; text: string }[];
  docs: { label: string; url: string }[];
}

const LEARN = 'https://learn.microsoft.com/en-us/azure/foundry';

/** What each offer means, summarized from the linked Microsoft Learn pages. */
const OFFER_HELP: Record<string, OfferHelp> = {
  standard: {
    title: 'Standard',
    summary: 'Pay per token on capacity shared with other customers. Best effort, no latency SLA.',
    items: [
      { term: 'Billing', text: 'per 1M input, cached-input and output tokens (plus cache writes for GPT-6 and newer); you pay only for what you use.' },
      { term: 'Global · Data Zones · Regional', text: 'where prompts are processed: in any Azure region, only within the EU, US or APAC data zone, or only within the Azure geography of your resource.' },
      { term: 'Best for', text: 'variable or bursty traffic, development and most production workloads. Microsoft recommends starting with Global Standard (lowest price, newest models, broadest regions).' },
    ],
    docs: [{ label: 'Deployment types in Foundry Models', url: `${LEARN}/foundry-models/concepts/deployment-types` }],
  },
  priority: {
    title: 'Priority Processing',
    summary: 'A Standard deployment with the priority service tier: lower, more consistent latency, still pay per token.',
    items: [
      { term: 'Billing', text: 'per token at the higher priority rate, no commitment. Uses the same quota as Standard.' },
      { term: 'Latency', text: 'a published latency target per model, e.g. 99 % of requests above 50 tokens/s for gpt-5.2.' },
      { term: 'Availability', text: 'Global Standard and Data Zone Standard (US) deployments only; enabled per deployment or per request (service_tier = priority).' },
      { term: 'Fallback', text: 'during rapid ramps (more than 50 % TPM increase within 15 minutes) or peak demand, requests can be processed and billed as Standard.' },
    ],
    docs: [{ label: 'Enable priority processing', url: `${LEARN}/openai/concepts/priority-processing` }],
  },
  provisioned: {
    title: 'Provisioned',
    summary: 'Dedicated model capacity, reserved in Provisioned Throughput Units (PTUs) and held for you whether or not you send requests. Suited to predictable, high-volume, latency-sensitive production traffic.',
    items: [
      { term: 'Billing', text: 'per PTU per hour, or with a 1-month or 1-year Azure reservation at a lower monthly rate. In this viewer the negotiated discount applies to the hourly rate, not to reservations.' },
      { term: 'Sizing', text: 'the PTUs needed depend on model, peak TPM, input/output mix and prompt caching (cache reads, and for GPT-6 and newer cache writes). Each model has a minimum deployment size and an increment.' },
      { term: 'Latency', text: 'guaranteed throughput with a latency target per model. PTU quota is granted per subscription, region and deployment type.' },
    ],
    docs: [
      { label: 'Provisioned throughput', url: `${LEARN}/openai/concepts/provisioned-throughput` },
      { label: 'Determine PTU sizing for a workload', url: `${LEARN}/openai/how-to/provisioned-throughput-sizing` },
    ],
  },
  batch: {
    title: 'Batch',
    summary: 'Large files of requests processed asynchronously at a discount.',
    items: [
      { term: 'Billing', text: 'per token at 50 % less than Global Standard.' },
      { term: 'Turnaround', text: 'target within 24 hours; results are returned asynchronously, with no latency SLA.' },
      { term: 'Quota', text: 'a separate enqueued-token quota, so your online deployments are not affected. Available as Global Batch or Data Zone Batch.' },
    ],
    docs: [{ label: 'Global batch processing', url: `${LEARN}/openai/how-to/batch` }],
  },
};

// Long enough to move the pointer from the offer button across the gap onto the tooltip and its links.
const HIDE_DELAY_MS = 200;
// Hover intent: passing over an offer box on the way to the deployment types below does not open the tooltip.
const SHOW_DELAY_MS = 300;
const WIDE_PX = 540;
let current: { tip: HTMLElement; anchor: HTMLElement } | null = null;
// Set while focus is moved back to an offer box programmatically (Escape), so that focus does not reopen the tip.
let refocusing = false;

function place(tip: HTMLElement, anchor: HTMLElement) {
  const margin = 10;
  const gap = 8;
  tip.style.width = '';
  tip.style.maxHeight = '';
  const a = anchor.getBoundingClientRect();
  const below = window.innerHeight - a.bottom - gap - margin;
  const above = a.top - gap - margin;
  // The tip must never cover its own offer box. If it fits on neither side, widen it first, then let it scroll.
  let t = tip.getBoundingClientRect();
  if (t.height > Math.max(below, above)) { tip.style.width = `${WIDE_PX}px`; t = tip.getBoundingClientRect(); }
  const useBelow = t.height <= below || below >= above;
  const space = useBelow ? below : above;
  if (t.height > space) { tip.style.maxHeight = `${space}px`; t = tip.getBoundingClientRect(); }
  const left = Math.min(Math.max(margin, a.left + a.width / 2 - t.width / 2), window.innerWidth - t.width - margin);
  const top = useBelow ? a.bottom + gap : a.top - gap - t.height;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hide() {
  current?.tip.classList.remove('show');
  current = null;
}

const reposition = () => { if (current) place(current.tip, current.anchor); };
window.addEventListener('scroll', reposition, true);
window.addEventListener('resize', reposition);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !current) return;
  const { tip, anchor } = current;
  const hadFocus = tip.contains(document.activeElement);
  hide();
  if (hadFocus) {
    refocusing = true;
    anchor.focus();
    refocusing = false;
  }
});

/** Moves focus to the next focusable element after `el` (the tooltip itself sits at the end of <body>). */
function focusAfter(el: HTMLElement) {
  const all = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((x) => !x.closest('.offer-tip, .stage-tip') && !x.hasAttribute('disabled') && x.offsetParent !== null);
  all[all.indexOf(el) + 1]?.focus();
}

/** Explains an offer when its button is hovered or focused, with links to the official documentation. */
export function attachOfferHelp(button: HTMLElement, offerId: string) {
  const help = OFFER_HELP[offerId];
  if (!help) return;
  const hint = h('p', { class: 'tip-hint' });
  const tip = h('div', { class: 'offer-tip', id: `offer-tip-${offerId}` },
    h('div', { class: 'tip-title' }, h('span', { class: `tip-swatch offer-${offerId}` }), help.title),
    h('p', { class: 'tip-summary' }, help.summary),
    h('ul', { class: 'tip-list' }, ...help.items.map((i) => h('li', {}, h('strong', {}, i.term), ' – ', i.text))),
    h('div', { class: 'tip-links' },
      h('span', { class: 'tip-links-title' }, 'Microsoft Learn'),
      ...help.docs.map((d) => h('a', { href: d.url, target: '_blank', rel: 'noreferrer', title: `${d.url} (opens in a new tab)` }, `${d.label} ↗`))),
    hint,
  );
  document.body.append(tip);
  button.setAttribute('aria-describedby', tip.id);

  const updateHint = () => {
    hint.textContent = button.getAttribute('aria-pressed') === 'true'
      ? 'Click the box again to show all models and regions.'
      : `Click the box to show only the models and regions that offer ${help.title}.`;
  };
  // Each tip has its own timers, so a late hide from one tip can never close another one that is open now.
  let timer = 0;
  let showTimer = 0;
  const hideSelf = () => { window.clearTimeout(timer); if (current?.tip === tip) hide(); };
  const scheduleHide = () => { window.clearTimeout(timer); timer = window.setTimeout(hideSelf, HIDE_DELAY_MS); };
  const show = () => {
    window.clearTimeout(timer);
    window.clearTimeout(showTimer);
    if (current && current.tip !== tip) hide();
    updateHint();
    tip.classList.add('show');
    current = { tip, anchor: button };
    place(tip, button);
  };

  // While another offer tooltip is open, moving to the next offer box switches immediately.
  button.addEventListener('mouseenter', () => {
    window.clearTimeout(showTimer);
    if (current) show();
    else showTimer = window.setTimeout(show, SHOW_DELAY_MS);
  });
  button.addEventListener('mouseleave', () => { window.clearTimeout(showTimer); scheduleHide(); });
  button.addEventListener('focus', () => { if (!refocusing) show(); });
  // Pressing the box applies the filter; close the tip so it does not cover the deployment types below.
  button.addEventListener('click', () => { window.clearTimeout(showTimer); hideSelf(); });
  button.addEventListener('blur', (e) => { if (!tip.contains(e.relatedTarget as Node | null)) scheduleHide(); });
  tip.addEventListener('mouseenter', () => window.clearTimeout(timer));
  tip.addEventListener('mouseleave', scheduleHide);
  tip.addEventListener('focusout', (e) => {
    const to = e.relatedTarget as Node | null;
    if (to !== button && !tip.contains(to)) scheduleHide();
  });

  // Keyboard: Tab from the button enters the docs links; Tab past the last link continues after the button.
  button.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey && tip.classList.contains('show')) {
      e.preventDefault();
      tip.querySelector('a')?.focus();
    }
  });
  tip.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const links = [...tip.querySelectorAll('a')];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (!e.shiftKey && i === links.length - 1) { e.preventDefault(); hide(); focusAfter(button); }
    else if (e.shiftKey && i === 0) { e.preventDefault(); button.focus(); }
  });
}
