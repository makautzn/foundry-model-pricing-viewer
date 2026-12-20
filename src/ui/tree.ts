import type { Offer, Scope } from '../lib/types';
import type { PaygResult, PtuResult } from '../lib/pricing';
import { h } from './dom';
import { money, num } from './format';
import { attachOfferHelp } from './offerHelp';

export interface LeafDef {
  id: string;
  label: string;
  kind: 'payg' | 'ptu';
  offer?: Offer;
  scope: Scope;
  badge?: { text: string; variant: 'new' | 'soon' | 'sla' };
}

export interface OfferDef {
  id: string;
  label: string;
  leaves: LeafDef[];
}

const SCOPE_LABEL: Record<Scope, string> = { global: 'Global', datazone: 'Data Zones', regional: 'Regional' };
const leaf = (prefix: string, kind: 'payg' | 'ptu', scope: Scope, offer?: Offer, badge?: LeafDef['badge']): LeafDef => ({
  id: `${prefix}-${scope}`, label: SCOPE_LABEL[scope], kind, scope, offer, badge,
});

/** Layout follows the "Foundry Model Offerings" graphic. Badges are static labels from that graphic. */
export const OFFERS: OfferDef[] = [
  { id: 'standard', label: 'Standard', leaves: [leaf('standard', 'payg', 'global', 'standard'), leaf('standard', 'payg', 'datazone', 'standard'), leaf('standard', 'payg', 'regional', 'standard')] },
  { id: 'priority', label: 'Priority Processing', leaves: [leaf('priority', 'payg', 'global', 'priority', { text: 'New', variant: 'new' }), leaf('priority', 'payg', 'datazone', 'priority', { text: 'Coming Soon', variant: 'soon' })] },
  { id: 'provisioned', label: 'Provisioned', leaves: [leaf('provisioned', 'ptu', 'global', undefined, { text: 'SLA', variant: 'sla' }), leaf('provisioned', 'ptu', 'datazone', undefined, { text: 'SLA', variant: 'sla' }), leaf('provisioned', 'ptu', 'regional', undefined, { text: 'SLA', variant: 'sla' })] },
  { id: 'batch', label: 'Batch', leaves: [leaf('batch', 'payg', 'global', 'batch'), leaf('batch', 'payg', 'datazone', 'batch')] },
];

/** Priority Processing deployments shown below Standard Global / Data Zones in the graphic. */
export const EXTRA_PRIORITY: LeafDef[] = [
  { id: 'standard-priority-global', label: 'Priority Processing', kind: 'payg', offer: 'priority', scope: 'global', badge: { text: 'SLA', variant: 'sla' } },
  { id: 'standard-priority-datazone', label: 'Priority Processing', kind: 'payg', offer: 'priority', scope: 'datazone', badge: { text: 'SLA', variant: 'sla' } },
];

export const ALL_LEAVES: LeafDef[] = [...OFFERS.flatMap((o) => o.leaves), ...EXTRA_PRIORITY];

/** The offer box a leaf belongs to (PTU leaves hang below Provisioned). */
export const offerIdOf = (def: LeafDef): string => (def.kind === 'ptu' ? 'provisioned' : def.offer!);

export interface LeafView {
  result: PaygResult | PtuResult;
  cheapest: boolean;
}

export interface TreeHandle {
  root: HTMLElement;
  update(views: Map<string, LeafView>, currency: string, discount: number): void;
  setSummary(text: string): void;
  /** Marks one offer box as pressed (filter active), or releases all of them with null. */
  setSelectedOffer(id: string | null): void;
  /** Marks the deployment-type boxes (Global / Data Zones / Regional) of the filtered offer as pressed. */
  setSelectedScope(offer: string | null, scope: Scope | null): void;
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
    return h('div', { class: 'leaf-wrap' }, el, def.badge ? h('span', { class: `badge badge-${def.badge.variant}` }, def.badge.text) : null);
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
  const extraWraps = EXTRA_PRIORITY.map(makeLeaf);
  const extraCells = OFFERS.map((o) => h('div', { class: `cell leaf-cell n${o.leaves.length}` }, ...(o.id === 'standard' ? extraWraps : [])));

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
    band('', 'band-extra', ...extraCells),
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
    fan(leafEls.get('standard-global')!, [leafEls.get('standard-priority-global')!]);
    fan(leafEls.get('standard-datazone')!, [leafEls.get('standard-priority-datazone')!]);
  }

  function update(views: Map<string, LeafView>, currency: string, discount: number) {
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
        continue;
      }
      el.classList.toggle('unavailable', !v || !v.result.available);
      el.classList.toggle('cheapest', !!v?.cheapest);
      if (!v || !v.result.available) {
        price.textContent = 'n/a';
        sub.textContent = 'not available';
        continue;
      }
      price.textContent = `${money(v.result.monthly, currency)}`;
      // Only hourly PTU carries the negotiated discount, so only those leaves show it.
      if (v.result.kind === 'ptu') {
        sub.textContent = `${num(v.result.ptus, 0)} PTU · ${discount > 0 && v.result.selectedPricing === 'hourly' ? `−${num(discount * 100, 1)}%` : '/mo'}`;
      } else sub.textContent = '/mo';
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
  return { root, update, redraw, setSelectedOffer, setSelectedScope, setSummary: (t) => { summaryEl.textContent = t; requestAnimationFrame(redraw); } };
}
