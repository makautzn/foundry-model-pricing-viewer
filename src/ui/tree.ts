import type { Offer, Scope } from '../lib/types';
import type { PaygResult, PtuResult, Workload } from '../lib/pricing';
import { h } from './dom';
import { money, num } from './format';
import { attachOfferHelp } from './offerHelp';

export interface Badge {
  text: string;
  variant: 'sla' | 'region';
}

export interface LeafDef {
  id: string;
  label: string;
  kind: 'payg' | 'ptu';
  offer?: Offer;
  scope: Scope;
  badges?: Badge[];
}

export interface OfferDef {
  id: string;
  label: string;
  leaves: LeafDef[];
}

const SCOPE_LABEL: Record<Scope, string> = { global: 'Global', datazone: 'Data Zones', regional: 'Regional' };
const leaf = (prefix: string, kind: 'payg' | 'ptu', scope: Scope, offer?: Offer, badges?: Badge[]): LeafDef => ({
  id: `${prefix}-${scope}`, label: SCOPE_LABEL[scope], kind, scope, offer, badges,
});

const SLA: Badge = { text: 'SLA', variant: 'sla' };
// Microsoft Learn: priority processing runs on Global Standard and Data Zone Standard (US) deployments only.
const US_ONLY: Badge = { text: 'US only', variant: 'region' };

/** Layout follows the "Foundry Model Offerings" graphic. Badges are static labels. */
export const OFFERS: OfferDef[] = [
  { id: 'standard', label: 'Standard', leaves: [leaf('standard', 'payg', 'global', 'standard'), leaf('standard', 'payg', 'datazone', 'standard'), leaf('standard', 'payg', 'regional', 'standard')] },
  { id: 'priority', label: 'Priority Processing', leaves: [leaf('priority', 'payg', 'global', 'priority', [SLA]), leaf('priority', 'payg', 'datazone', 'priority', [SLA, US_ONLY])] },
  { id: 'provisioned', label: 'Provisioned', leaves: [leaf('provisioned', 'ptu', 'global', undefined, [SLA]), leaf('provisioned', 'ptu', 'datazone', undefined, [SLA]), leaf('provisioned', 'ptu', 'regional', undefined, [SLA])] },
  { id: 'batch', label: 'Batch', leaves: [leaf('batch', 'payg', 'global', 'batch'), leaf('batch', 'payg', 'datazone', 'batch')] },
];

export const ALL_LEAVES: LeafDef[] = OFFERS.flatMap((o) => o.leaves);

/** The offer box a leaf belongs to (PTU leaves hang below Provisioned). */
export const offerIdOf = (def: LeafDef): string => (def.kind === 'ptu' ? 'provisioned' : def.offer!);

export interface LeafView {
  result: PaygResult | PtuResult;
  cheapest: boolean;
}

export interface TreeHandle {
  root: HTMLElement;
  update(views: Map<string, LeafView>, currency: string, discount: number, reservation?: Workload['reservation']): void;
  setSummary(text: string): void;
  /** Marks one offer box as pressed (filter active), or releases all of them with null. */
  setSelectedOffer(id: string | null): void;
  /** Marks the deployment-type boxes (Global / Data Zones / Regional) of the filtered offer as pressed. */
  setSelectedScope(offer: string | null, scope: Scope | null): void;
  /** Marks one deployment-type box as linked to the hovered chart element, or none with null. */
  highlight(id: string | null): void;
  /** The full-width bottom row below the deployment types; the charts are placed here. */
  dock: HTMLElement;
  redraw(): void;
}

export function buildTree(
  onShow: (id: string, el: HTMLElement) => void,
  onHide: () => void,
  onOffer: (id: string) => void,
  onLeaf: (def: LeafDef) => void,
): TreeHandle {
  const leafEls = new Map<string, HTMLElement>();

  const makeLeaf = (def: LeafDef) => {
    const el = h('div', {
      class: 'leaf', tabindex: 0, 'data-leaf': def.id, role: 'button', 'aria-pressed': 'false', 'aria-label': def.label,
    },
      h('div', { class: 'leaf-label' }, def.label),
      h('div', { class: 'leaf-price' }, '–'),
      h('div', { class: 'leaf-sub' }, ''),
    );
    el.addEventListener('mouseenter', () => onShow(def.id, el));
    el.addEventListener('focus', () => onShow(def.id, el));
    el.addEventListener('mouseleave', onHide);
    el.addEventListener('blur', onHide);
    el.addEventListener('click', () => onLeaf(def));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onLeaf(def); }
    });
    leafEls.set(def.id, el);
    const badges = def.badges?.length
      ? h('div', { class: 'badges' }, ...def.badges.map((b) => h('span', { class: `badge badge-${b.variant}` }, b.text)))
      : null;
    return h('div', { class: 'leaf-wrap' }, el, badges);
  };

  const summaryEl = h('span', { class: 'np-sub' }, '');
  const productBox = h('div', { class: 'node node-product' },
    h('span', { class: 'np-title' }, 'Foundry Models'),
    summaryEl,
  );
  const offerBoxes = OFFERS.map((o) => {
    // The explanation (with docs links) comes from attachOfferHelp, so no native title tooltip here.
    const b = h('button', {
      class: `node node-offer offer-${o.id}`, type: 'button', 'data-offer': o.id, 'aria-pressed': 'false',
    }, o.label);
    b.addEventListener('click', () => onOffer(o.id));
    attachOfferHelp(b, o.id);
    return b;
  });
  const offerCells = OFFERS.map((o, i) => h('div', { class: `cell n${o.leaves.length}` }, offerBoxes[i]));
  const leafCells = OFFERS.map((o) => h('div', { class: `cell leaf-cell n${o.leaves.length}` }, ...o.leaves.map(makeLeaf)));
  const dock = h('div', { class: 'tree-dock' });

  const band = (title: string, cls: string, ...cells: HTMLElement[]) =>
    h('div', { class: `band ${cls}` }, h('div', { class: 'band-title' }, title), h('div', { class: 'band-body' }, ...cells));

  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('class', 'connectors');

  const root = h('div', { class: 'tree' },
    svg,
    band('Product', 'band-product', h('div', { class: 'cell cell-wide' }, productBox)),
    band('Offer', 'band-offer', ...offerCells),
    band('Regional', 'band-regional', ...leafCells),
    dock,
  );

  const line = (x1: number, y1: number, x2: number, y2: number) => {
    const l = document.createElementNS(svgNs, 'line');
    l.setAttribute('x1', String(x1)); l.setAttribute('y1', String(y1));
    l.setAttribute('x2', String(x2)); l.setAttribute('y2', String(y2));
    svg.append(l);
  };

  function redraw() {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const base = root.getBoundingClientRect();
    svg.setAttribute('width', String(base.width));
    svg.setAttribute('height', String(base.height));
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { cx: r.left - base.left + r.width / 2, top: r.top - base.top, bottom: r.bottom - base.top };
    };
    const fan = (parent: Element, children: Element[]) => {
      if (!children.length) return;
      const p = box(parent);
      const cs = children.map(box);
      const midY = (p.bottom + Math.min(...cs.map((c) => c.top))) / 2;
      line(p.cx, p.bottom, p.cx, midY);
      line(Math.min(p.cx, ...cs.map((c) => c.cx)), midY, Math.max(p.cx, ...cs.map((c) => c.cx)), midY);
      for (const c of cs) line(c.cx, midY, c.cx, c.top);
    };
    fan(productBox, offerBoxes);
    OFFERS.forEach((o, i) => fan(offerBoxes[i], o.leaves.map((l) => leafEls.get(l.id)!)));
  }

  function update(views: Map<string, LeafView>, currency: string, discount: number, reservation: Workload['reservation'] = 'none') {
    for (const def of ALL_LEAVES) {
      const el = leafEls.get(def.id)!;
      const v = views.get(def.id);
      const price = el.querySelector('.leaf-price') as HTMLElement;
      const sub = el.querySelector('.leaf-sub') as HTMLElement;
      if (views.size === 0) {
        // Nothing selected yet (e.g. right after an offer filter cleared the model and region).
        el.classList.remove('unavailable', 'cheapest');
        price.textContent = '–';
        sub.textContent = '';
      } else {
        el.classList.toggle('unavailable', !v || !v.result.available);
        el.classList.toggle('cheapest', !!v?.cheapest);
        if (!v || !v.result.available) {
          price.textContent = 'n/a';
          sub.textContent = 'not available';
        } else {
          price.textContent = `${money(v.result.monthly, currency)}`;
          // PTU reservations are billed at list price, so only pay-as-you-go and hourly PTU leaves show the discount.
          if (v.result.kind === 'ptu') {
            const r = v.result;
            sub.textContent = `${num(r.ptus, 0)} PTU · ${discount > 0 && r.selectedPricing === 'hourly' ? `−${num(discount * 100, 1)}%` : '/mo'}`;
            // A selected reservation is named on a second line; where none is published, the hourly price is used instead.
            if (reservation !== 'none') {
              const applied = r.selectedPricing !== 'hourly';
              sub.append(h('span', { class: applied ? 'leaf-term' : 'leaf-term warn' },
                applied ? (r.selectedPricing === '1m' ? '1-month res.' : '1-year res.') : 'no res. price'));
            }
          } else sub.textContent = discount > 0 ? `/mo · −${num(discount * 100, 1)}%` : '/mo';
        }
      }
      // The character count lets long values (tens of millions, or yen) shrink to fit the box instead of overflowing it.
      price.style.setProperty('--chars', String(Math.max(1, price.textContent?.length ?? 0)));
      sub.style.setProperty('--chars', String(Math.max(1, sub.firstChild?.textContent?.length ?? 0)));
    }
    requestAnimationFrame(redraw);
  }

  new ResizeObserver(() => redraw()).observe(root);
  function setSelectedOffer(id: string | null) {
    offerBoxes.forEach((b, i) => {
      const on = OFFERS[i].id === id;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-pressed', String(on));
    });
    root.classList.toggle('offer-filtered', id !== null);
  }
  function setSelectedScope(offer: string | null, scope: Scope | null) {
    for (const def of ALL_LEAVES) {
      const on = offer !== null && scope !== null && offerIdOf(def) === offer && def.scope === scope;
      const el = leafEls.get(def.id)!;
      el.classList.toggle('selected', on);
      el.setAttribute('aria-pressed', String(on));
    }
    root.classList.toggle('scope-filtered', offer !== null && scope !== null);
  }
  let linked: HTMLElement | null = null;
  function highlight(id: string | null) {
    linked?.classList.remove('linked');
    linked = id ? leafEls.get(id) ?? null : null;
    linked?.classList.add('linked');
  }
  return { root, dock, update, redraw, setSelectedOffer, setSelectedScope, highlight, setSummary: (t) => { summaryEl.textContent = t; requestAnimationFrame(redraw); } };
}
