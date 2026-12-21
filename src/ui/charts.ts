import {
  costBreakdown, costVsLoad, costVsVolume, listUnitPrices, pricePerMillion, ptuTerms,
  type BreakdownSegment, type ChartInput, type ChartOption, type OfferId, type PtuPricing,
} from '../lib/chartData';
import type { Scope } from '../lib/types';
import { TTL_NAME } from '../lib/pricing';
import { clear, h } from './dom';
import { compactMoney, compactTokens, money, num, pct } from './format';
import { decadeDomain, linearScale, logScale, logTicks, niceAxis, s } from './svg';

export type ChartTab = 'perM' | 'load' | 'volume' | 'breakdown' | 'ptu' | 'list';

export interface ChartsState {
  open: boolean;
  tab: ChartTab;
  /** Deployment type shown by the load and volume charts. */
  scope: Scope;
}

export interface ChartsContext extends ChartInput {
  currency: string;
}

export interface ChartsHandle {
  root: HTMLElement;
  update(ctx: ChartsContext | null): void;
}

const TABS: { id: ChartTab; label: string; title: string }[] = [
  { id: 'perM', label: 'Per 1M tokens', title: 'Your price per 1M tokens processed, lowest first' },
  { id: 'load', label: 'By load', title: 'Monthly cost by average load, with the Provisioned break-even' },
  { id: 'volume', label: 'By volume', title: 'Monthly cost by peak tokens per minute (log scales)' },
  { id: 'breakdown', label: 'Breakdown', title: 'What the monthly price is made of' },
  { id: 'ptu', label: 'PTU terms', title: 'Provisioned: hourly vs. 1-month vs. 1-year reservation' },
  { id: 'list', label: 'List prices', title: 'Retail list price per 1M tokens' },
];

const SCOPES: Scope[] = ['global', 'datazone', 'regional'];
const OFFER_NAME: Record<OfferId, string> = { standard: 'Standard', priority: 'Priority Processing', provisioned: 'Provisioned', batch: 'Batch' };
const OFFER_SHORT: Record<OfferId, string> = { standard: 'Standard', priority: 'Priority', provisioned: 'PTU', batch: 'Batch' };
const SCOPE_NAME: Record<Scope, string> = { global: 'Global', datazone: 'Data Zones', regional: 'Regional' };
const SCOPE_SHORT: Record<Scope, string> = { global: 'Global', datazone: 'DZ', regional: 'Regional' };
const TERM_NAME: Record<PtuPricing, string> = { hourly: 'Hourly', '1m': '1 month', '1y': '1 year' };
const TERM_LINE: Record<PtuPricing, string> = { hourly: 'PTU hourly', '1m': 'PTU 1-month', '1y': 'PTU 1-year' };
const TERM_DASH: Record<PtuPricing, string | undefined> = { hourly: '6 3', '1m': '2 2.5', '1y': undefined };
type SegKind = BreakdownSegment['kind'] | 'discount';
const SEG_ORDER: SegKind[] = ['input', 'cachedInput', 'cacheWrite', 'output', 'ptu', 'discount'];
const SEG: Record<SegKind, { name: string; cls: string }> = {
  input: { name: 'Input', cls: 'f-input' },
  cachedInput: { name: 'Cached input', cls: 'f-cached' },
  cacheWrite: { name: 'Cache writes', cls: 'f-write' },
  output: { name: 'Output', cls: 'f-output' },
  ptu: { name: 'PTUs', cls: 'f-provisioned' },
  discount: { name: 'Discount', cls: 'f-discount' },
};

const fullName = (o: ChartOption) => `${OFFER_NAME[o.offer]} · ${SCOPE_NAME[o.scope]}`;
const shortName = (o: ChartOption) => `${OFFER_SHORT[o.offer]} · ${SCOPE_SHORT[o.scope]}`;
const lineName = (o: ChartOption, pricing?: PtuPricing) =>
  pricing ? TERM_LINE[pricing] : o.offer === 'batch' ? 'Batch (async)' : OFFER_SHORT[o.offer];
const signedPct = (v: number) => `${v >= 0 ? '−' : '+'}${pct(Math.abs(v))}`;
/** Token counts rounded to a few significant digits, for approximate values read off a sampled curve. */
const roundTokens = (v: number, digits: number) => compactTokens(Number(v.toPrecision(digits)));

interface TipRow {
  label: string;
  value: string;
  cls?: string;
  sw?: SVGSVGElement;
}

interface Tip {
  title: string;
  rows: TipRow[];
  note?: string;
}

interface BarSeg {
  value: number;
  cls: string;
}

interface BarRow {
  label: string;
  /** A group title spanning the row (no bar). */
  header?: boolean;
  indent?: boolean;
  bold?: boolean;
  segments: BarSeg[];
  value?: string;
  valueCls?: string;
  extra?: string;
  extraCls?: string;
  outline?: 'good' | 'sel';
  leafId?: string;
  tip?: Tip;
  aria?: string;
}

interface Axis {
  log: boolean;
  min: number;
  max: number;
  ticks: number[];
  fmt(v: number): string;
}

interface LineSpec {
  key: string;
  leafId: string;
  name: string;
  /** Palette name: standard, priority, provisioned or batch. */
  cls: string;
  dash?: string;
  bold?: boolean;
  /** Points in data units. */
  pts: [number, number][];
  /** Draw as a staircase: each value holds until the next point. */
  step?: boolean;
  at(x: number): number;
  info?(x: number): string;
}

interface LineChartSpec {
  width: number;
  height: number;
  x: Axis;
  y: Axis;
  lines: LineSpec[];
  marker?: { x: number; label: string };
  dots?: { x: number; y: number; label?: string }[];
  /** Snaps a hovered x to the nearest drawn sample (sampled charts), so the tooltip shows exact values. */
  snap?(x: number): number;
  hoverTitle(x: number): string;
  aria: string;
  currency: string;
}

/* ---------- swatches and markers ---------- */

function lineSwatch(cls: string, dash?: string, bold?: boolean): SVGSVGElement {
  return s('svg', { class: 'sw', width: 18, height: 8, viewBox: '0 0 18 8', 'aria-hidden': 'true' },
    s('line', { class: `ln s-${cls}${bold ? ' bold' : ''}`, x1: 1, y1: 4, x2: 17, y2: 4, 'stroke-dasharray': dash }));
}

function boxSwatch(cls: string): SVGSVGElement {
  return s('svg', { class: 'sw', width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': 'true' },
    s('rect', { class: `${cls} sw-box`, x: 0.5, y: 0.5, width: 9, height: 9, rx: 2 }));
}

type Shape = 'circle' | 'diamond' | 'triangle' | 'square';
function marker(kind: Shape, x: number, y: number, cls: string, r = 4): SVGElement {
  if (kind === 'circle') return s('circle', { class: cls, cx: x, cy: y, r: r * 0.9 });
  if (kind === 'square') return s('rect', { class: cls, x: x - r * 0.8, y: y - r * 0.8, width: r * 1.6, height: r * 1.6, rx: 1 });
  const d = kind === 'diamond'
    ? `M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`
    : `M${x} ${y - r}L${x + r} ${y + r * 0.8}L${x - r} ${y + r * 0.8}Z`;
  return s('path', { class: cls, d });
}

function shapeSwatch(kind: Shape, cls: string): SVGSVGElement {
  return s('svg', { class: 'sw', width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': 'true' }, marker(kind, 5, 5, cls, 4));
}

function hatchDefs(): SVGDefsElement {
  return s('defs', {},
    s('pattern', { id: 'chart-hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
      s('rect', { class: 'hatch-bg', width: 4, height: 4 }),
      s('line', { class: 'hatch-line', x1: 1, y1: 0, x2: 1, y2: 4 })));
}

/**
 * The chart panel in the tree's full-width bottom row, below the deployment types: six tabs over the deployment types
 * that are available for the selected model and region, drawn to fill the panel. Hovering a bar or a line highlights
 * the matching box in the tree (onHover).
 */
export function buildCharts(
  initial: Partial<ChartsState>,
  onState: (state: ChartsState) => void,
  onHover: (leafId: string | null) => void,
): ChartsHandle {
  const st: ChartsState = {
    open: initial.open !== false,
    tab: TABS.some((t) => t.id === initial.tab) ? (initial.tab as ChartTab) : 'perM',
    scope: SCOPES.includes(initial.scope as Scope) ? (initial.scope as Scope) : 'global',
  };
  let ctx: ChartsContext | null = null;
  let renderedWidth = 0;
  let renderedHeight = 0;
  let hoverLeaf: string | null = null;

  /* ---------- structure ---------- */

  const count = h('span', { class: 'charts-count' });
  // Open, only the chevron shows (left of the tabs); collapsed, the bar also names the charts and the number of deployment types.
  const toggle = h('button', { type: 'button', class: 'charts-toggle', 'aria-label': 'Charts', 'aria-controls': 'chart-tabs charts-body' },
    h('span', { class: 'chev', 'aria-hidden': 'true' }), h('span', { class: 'charts-label' }, 'Charts'), count);
  toggle.addEventListener('click', () => {
    st.open = !st.open;
    onState({ ...st });
    applyOpen();
  });

  const tabButtons = TABS.map((t) => {
    const b = h('button', { type: 'button', role: 'tab', id: `chart-tab-${t.id}`, 'aria-controls': 'chart-panel', title: t.title }, t.label);
    b.addEventListener('click', () => selectTab(t.id));
    return b;
  });
  const tabs = h('div', { class: 'chart-tabs', id: 'chart-tabs', role: 'tablist', 'aria-label': 'Charts' }, ...tabButtons);
  tabs.addEventListener('keydown', (e) => {
    const i = TABS.findIndex((t) => t.id === st.tab);
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const n = (next + TABS.length) % TABS.length;
    selectTab(TABS[n].id);
    tabButtons[n].focus();
  });

  const scopeButtons = SCOPES.map((sc) => {
    const b = h('button', { type: 'button', 'data-scope': sc, 'aria-pressed': 'false' }, SCOPE_NAME[sc]);
    b.addEventListener('click', () => {
      st.scope = sc;
      onState({ ...st });
      render();
    });
    return b;
  });
  const scopeBar = h('div', { class: 'chart-scope', role: 'group', 'aria-label': 'Deployment type' }, ...scopeButtons);
  const caption = h('p', { class: 'chart-caption' });
  const plot = h('div', { class: 'chart-plot' });
  const legend = h('div', { class: 'chart-legend' });
  const note = h('div', { class: 'chart-note' });
  // Text is measured with the chart's own styles, so labels and values never collide.
  const measure = s('text', {});
  const panel = h('div', { class: 'chart', id: 'chart-panel', role: 'tabpanel' },
    scopeBar, caption, plot, legend, note, s('svg', { class: 'chart-measure', 'aria-hidden': 'true' }, measure));
  const body = h('div', { class: 'charts-body', id: 'charts-body' }, panel);
  const root = h('section', { class: 'charts', 'aria-label': 'Charts' }, h('div', { class: 'charts-head' }, toggle, tabs), body);

  function applyOpen() {
    root.classList.toggle('open', st.open);
    body.hidden = !st.open;
    toggle.setAttribute('aria-expanded', String(st.open));
    toggle.title = st.open ? 'Hide the charts' : 'Show the charts';
    if (st.open) render();
    else resetHover();
  }

  const tip = h('div', { class: 'chart-tip', role: 'tooltip' });
  document.body.append(tip);

  let resizeFrame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      if (!st.open || plot.clientWidth <= 0) return;
      if (Math.abs(plot.clientWidth - renderedWidth) > 1 || Math.abs(plot.clientHeight - renderedHeight) > 2) render();
    });
  }).observe(plot);

  /* ---------- hover: tree link and tooltip ---------- */

  function setHover(leafId: string | null) {
    if (leafId === hoverLeaf) return;
    hoverLeaf = leafId;
    onHover(leafId);
  }

  function resetHover() {
    tip.classList.remove('show');
    setHover(null);
  }

  // Beside the pointer and kept inside the chart panel where possible, so the tree above (with the highlighted box) stays visible.
  function placeTip(x: number, y: number) {
    const m = 8;
    const off = 16;
    const t = tip.getBoundingClientRect();
    const panelBox = root.getBoundingClientRect();
    let left = x + off;
    if (left + t.width > window.innerWidth - m) left = x - off - t.width;
    left = Math.min(Math.max(m, left), window.innerWidth - t.width - m);
    const minTop = Math.max(m, panelBox.top);
    const maxTop = Math.min(window.innerHeight - m, panelBox.bottom) - t.height;
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(m, Math.min(Math.max(y - t.height / 2, minTop), maxTop))}px`;
  }

  function showTip(t: Tip, x: number, y: number) {
    clear(tip);
    tip.append(
      h('div', { class: 'ct-title' }, t.title),
      ...t.rows.map((r) => h('div', { class: `ct-row ${r.cls ?? ''}` }, h('span', { class: 'l' }, r.sw ?? null, r.label), h('span', { class: 'v' }, r.value))),
    );
    if (t.note) tip.append(h('div', { class: 'ct-note' }, t.note));
    tip.classList.add('show');
    placeTip(x, y);
  }

  function attachHover(el: SVGElement, leafId: string | undefined, t: Tip | undefined) {
    const enter = (x: number, y: number) => {
      el.classList.add('hot');
      setHover(leafId ?? null);
      if (t) showTip(t, x, y);
    };
    const leave = () => {
      el.classList.remove('hot');
      resetHover();
    };
    el.addEventListener('mouseenter', (e) => enter(e.clientX, e.clientY));
    el.addEventListener('mousemove', (e) => { if (t) placeTip(e.clientX, e.clientY); });
    el.addEventListener('mouseleave', leave);
    el.addEventListener('focus', () => {
      const r = el.getBoundingClientRect();
      enter(r.left + r.width / 2, r.top + r.height / 2);
    });
    el.addEventListener('blur', leave);
  }

  function textWidth(text: string, cls: string): number {
    measure.setAttribute('class', cls);
    measure.textContent = text;
    const w = measure.getComputedTextLength();
    return w > 0 ? w : text.length * 6;
  }

  /* ---------- generic renderers ---------- */

  function barChart(rows: BarRow[], width: number, max: number, availH: number, hatch = false): SVGSVGElement {
    const n = rows.filter((r) => !r.header).length;
    const heads = rows.length - n;
    // The rows share the plot height: at least 18 px each, at most 46 px; bars stay about half the row (at most 20 px).
    const rowH = Math.max(18, Math.min(46, Math.floor((availH - 2) / Math.max(1, n + heads * 0.85))));
    const headH = Math.max(15, Math.min(30, Math.floor(rowH * 0.85)));
    const barH = Math.max(11, Math.min(20, Math.round(rowH * 0.5)));
    const gap = 6;
    const indent = 10;
    const labelW = Math.ceil(Math.max(0, ...rows.filter((r) => !r.header)
      .map((r) => textWidth(r.label, r.bold ? 'bar-label b' : 'bar-label') + (r.indent ? indent : 0)))) + gap;
    const valueW = Math.ceil(Math.max(0, ...rows.filter((r) => !r.header)
      .map((r) => (r.value ? textWidth(r.value, `bar-value ${r.valueCls ?? ''}`) : 0) + (r.extra ? 4 + textWidth(r.extra, 'bar-extra') : 0)))) + gap;
    const x0 = labelW;
    const sx = linearScale(0, max > 0 ? max : 1, x0, Math.max(x0 + 30, width - valueW));
    const svg = s('svg', { class: 'bars', role: 'group', 'aria-label': caption.textContent ?? '' });
    if (hatch) svg.append(hatchDefs());
    let y = 1;
    for (const r of rows) {
      if (r.header) {
        const g = s('g', { class: 'bar-head' },
          s('rect', { class: 'hit', x: 0, y, width, height: headH, rx: 4 }),
          s('text', { class: 'bar-head-text', x: 2, y: y + headH / 2, dy: '0.35em' }, r.label));
        attachHover(g, r.leafId, r.tip);
        svg.append(g);
        y += headH;
        continue;
      }
      const g = s('g', { class: 'bar-row', tabindex: r.leafId ? 0 : undefined, role: 'img', 'aria-label': r.aria ?? `${r.label}: ${r.value ?? ''}` });
      g.append(
        s('rect', { class: 'hit', x: 0, y, width, height: rowH, rx: 4 }),
        s('text', { class: r.bold ? 'bar-label b' : 'bar-label', x: labelW - gap, y: y + rowH / 2, dy: '0.35em', 'text-anchor': 'end' }, r.label),
      );
      const by = y + (rowH - barH) / 2;
      let sum = 0;
      for (const seg of r.segments) {
        if (!(seg.value > 0)) continue;
        const a = sx(sum);
        sum += seg.value;
        g.append(s('rect', { class: `bar ${seg.cls}`, x: a, y: by, width: Math.max(0.6, sx(sum) - a), height: barH }));
      }
      if (r.outline && sum > 0) {
        g.append(s('rect', { class: `bar-outline ${r.outline}`, x: x0 - 1, y: by - 1, width: sx(sum) - x0 + 2, height: barH + 2, rx: 2 }));
      }
      if (r.value || r.extra) {
        const t = s('text', { class: 'bar-value', x: (sum > 0 ? sx(sum) : x0) + 4, y: y + rowH / 2, dy: '0.35em' });
        if (r.value) t.append(s('tspan', { class: r.valueCls }, r.value));
        if (r.extra) t.append(s('tspan', { class: `bar-extra ${r.extraCls ?? ''}`, dx: r.value ? 4 : 0 }, r.extra));
        g.append(t);
      }
      attachHover(g, r.leafId, r.tip);
      svg.append(g);
      y += rowH;
    }
    const height = Math.ceil(y + 1);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    return svg;
  }

  function lineChart(c: LineChartSpec): { svg: SVGSVGElement; emphasise(key: string | null): void } {
    const W = c.width;
    const H = c.height;
    const m = { l: Math.ceil(Math.max(...c.y.ticks.map((t) => textWidth(c.y.fmt(t), 'axis')))) + 7, r: 10, t: 10, b: 20 };
    const sx = (c.x.log ? logScale : linearScale)(c.x.min, c.x.max, m.l, W - m.r);
    const sy = (c.y.log ? logScale : linearScale)(c.y.min, c.y.max, H - m.b, m.t);
    const cy = (v: number) => sy(Math.min(Math.max(v, c.y.min), c.y.max));
    const svg = s('svg', { class: 'lines', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': c.aria });

    const grid = s('g', { class: 'grid' });
    for (const t of c.y.ticks) {
      grid.append(s('line', { x1: m.l, x2: W - m.r, y1: sy(t), y2: sy(t) }));
      svg.append(s('text', { class: 'axis', x: m.l - 5, y: sy(t), dy: '0.35em', 'text-anchor': 'end' }, c.y.fmt(t)));
    }
    c.x.ticks.forEach((t, i) => {
      grid.append(s('line', { x1: sx(t), x2: sx(t), y1: m.t, y2: H - m.b }));
      const last = i === c.x.ticks.length - 1 && sx(t) > W - m.r - 12;
      svg.append(s('text', { class: 'axis', x: sx(t), y: H - m.b + 14, 'text-anchor': last ? 'end' : 'middle' }, c.x.fmt(t)));
    });
    svg.prepend(grid);

    if (c.marker) {
      const x = sx(Math.min(Math.max(c.marker.x, c.x.min), c.x.max));
      const right = x > (m.l + W - m.r) / 2;
      svg.append(
        s('line', { class: 'marker', x1: x, x2: x, y1: m.t, y2: H - m.b }),
        s('text', { class: 'marker-label', x: right ? x - 4 : x + 4, y: m.t + 8, 'text-anchor': right ? 'end' : 'start' }, c.marker.label),
      );
    }

    const series = new Map<string, SVGGElement>();
    for (const l of c.lines) {
      let d = '';
      l.pts.forEach(([x, y], i) => {
        if (i === 0) d = `M${sx(x).toFixed(2)} ${cy(y).toFixed(2)}`;
        else if (l.step) d += `H${sx(x).toFixed(2)}V${cy(y).toFixed(2)}`;
        else d += `L${sx(x).toFixed(2)} ${cy(y).toFixed(2)}`;
      });
      const g = s('g', { class: 'series' }, s('path', { class: `ln s-${l.cls}${l.bold ? ' bold' : ''}`, d, 'stroke-dasharray': l.dash }));
      series.set(l.key, g);
      svg.append(g);
    }
    for (const d of c.dots ?? []) {
      svg.append(s('circle', { class: 'dot', cx: sx(d.x), cy: cy(d.y), r: 3.4 }));
      if (d.label) svg.append(s('text', { class: 'dot-label', x: sx(d.x) - 5, y: cy(d.y) - 6, 'text-anchor': 'end' }, d.label));
    }

    const emphasise = (key: string | null) => {
      svg.classList.toggle('has-hot', key !== null);
      for (const [k, g] of series) g.classList.toggle('hot', k === key);
    };
    const cross = s('line', { class: 'cross', y1: m.t, y2: H - m.b, visibility: 'hidden' });
    const knobs = s('g', { class: 'knobs' });
    const overlay = s('rect', { class: 'overlay', x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b });
    svg.append(cross, knobs, overlay);

    const move = (e: MouseEvent) => {
      const r = svg.getBoundingClientRect();
      const py = (e.clientY - r.top) * (H / r.height);
      const raw = sx.invert(Math.min(Math.max((e.clientX - r.left) * (W / r.width), m.l), W - m.r));
      const x = c.snap ? c.snap(raw) : raw;
      const px = sx(x);
      const vals = c.lines.map((l) => ({ l, v: l.at(x) })).filter((o) => !c.y.log || o.v > 0);
      if (!vals.length) return;
      const best = vals.reduce((a, b) => (Math.abs(cy(b.v) - py) < Math.abs(cy(a.v) - py) ? b : a));
      emphasise(best.l.key);
      cross.setAttribute('x1', String(px));
      cross.setAttribute('x2', String(px));
      cross.setAttribute('visibility', 'visible');
      clear(knobs);
      for (const o of vals) knobs.append(s('circle', { class: `knob s-${o.l.cls}`, cx: px, cy: cy(o.v), r: o === best ? 3.6 : 2.4 }));
      setHover(best.l.leafId);
      showTip({
        title: c.hoverTitle(x),
        rows: [...vals].sort((a, b) => b.v - a.v).map((o) => ({
          label: o.l.info ? `${o.l.name} · ${o.l.info(x)}` : o.l.name,
          value: money(o.v, c.currency),
          cls: o === best ? 'hot' : '',
          sw: lineSwatch(o.l.cls, o.l.dash, o.l.bold),
        })),
      }, e.clientX, e.clientY);
    };
    overlay.addEventListener('mouseenter', move);
    overlay.addEventListener('mousemove', move);
    overlay.addEventListener('mouseleave', () => {
      emphasise(null);
      cross.setAttribute('visibility', 'hidden');
      clear(knobs);
      resetHover();
    });
    return { svg, emphasise };
  }

  function lineLegend(lines: LineSpec[], emphasise: (key: string | null) => void) {
    for (const l of lines) {
      const item = h('span', { class: 'lg lg-link', tabindex: 0 }, lineSwatch(l.cls, l.dash, l.bold), l.name);
      const on = () => { emphasise(l.key); setHover(l.leafId); };
      const off = () => { emphasise(null); setHover(null); };
      item.addEventListener('mouseenter', on);
      item.addEventListener('mouseleave', off);
      item.addEventListener('focus', on);
      item.addEventListener('blur', off);
      legend.append(item);
    }
  }

  const legendItem = (sw: SVGSVGElement, label: string) => h('span', { class: 'lg' }, sw, label);
  const empty = (msg: string) => { plot.append(h('p', { class: 'chart-empty' }, msg)); };

  /* ---------- A: your price per 1M tokens ---------- */

  function renderPerMillion(c: ChartsContext, width: number, height: number) {
    const w = c.workload;
    const cur = c.currency;
    const { tokensPerMonth, rows } = pricePerMillion(c);
    if (!rows.length) { empty('No tokens are processed at this workload: peak, average load or hours is 0.'); return; }
    caption.textContent = `Your monthly price ÷ the ${compactTokens(tokensPerMonth)} tokens processed a month (${pct(w.avgToPeak)} average load, ${num(w.hoursPerMonth, 0)} h).`;
    const bars: BarRow[] = rows.map((r) => {
      const res = r.option.result;
      const value = money(r.perMillion, cur, { precise: true });
      return {
        label: shortName(r.option),
        segments: [{ value: r.perMillion, cls: `f-${r.option.offer}` }],
        value,
        extra: r.option.async ? 'async' : r.cheapest ? 'lowest' : undefined,
        extraCls: r.option.async ? 'muted' : 'good',
        outline: r.cheapest ? 'good' : undefined,
        leafId: r.option.id,
        aria: `${fullName(r.option)}: ${value} per 1M tokens`,
        tip: {
          title: fullName(r.option),
          rows: [
            { label: 'Per 1M tokens', value, cls: 'hot' },
            { label: 'Your price / month', value: money(r.monthly, cur) },
            { label: 'Tokens / month', value: compactTokens(tokensPerMonth) },
            ...(res.kind === 'ptu' ? [{ label: 'PTUs', value: `${num(res.ptus, 0)} · ${TERM_NAME[res.selectedPricing].toLowerCase()}` }] : []),
          ],
          note: r.option.async
            ? 'Batch is asynchronous (target 24 h), so it is not ranked.'
            : res.kind === 'ptu' ? 'PTUs cost the same however many tokens they process, so the price per token falls as the load rises.' : undefined,
        },
      };
    });
    plot.append(barChart(bars, width, Math.max(...rows.map((r) => r.perMillion)), height));
    note.textContent = 'Green = lowest real-time price, as in the tree. All options process the same tokens.';
  }

  /* ---------- B: monthly cost by average load ---------- */

  function renderLoad(c: ChartsContext, width: number, height: number, scope: Scope) {
    const w = c.workload;
    const cur = c.currency;
    const data = costVsLoad(c, scope);
    caption.textContent = `Monthly cost by average load (share of the ${compactTokens(w.inputTpm + w.outputTpm)} TPM peak, ${num(w.hoursPerMonth, 0)} h). PTUs are billed whether used or not.`;
    const y = niceAxis(data.maxMonthly * 1.04, 4);
    const lines: LineSpec[] = data.lines.map((l) => ({
      key: l.key,
      leafId: l.option.id,
      name: lineName(l.option, l.pricing),
      cls: l.option.offer,
      dash: l.pricing ? TERM_DASH[l.pricing] : undefined,
      bold: !!l.pricing && l.selected,
      pts: [[0, l.base], [1, l.base + l.slope]],
      at: (x: number) => l.base + l.slope * x,
    }));
    const chart = lineChart({
      width, height: Math.max(140, height), currency: cur, lines,
      x: { log: false, min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1], fmt: (v) => pct(v) },
      y: { log: false, min: 0, max: y.max, ticks: y.ticks, fmt: (v) => compactMoney(v, cur) },
      marker: { x: data.currentLoad, label: `now ${pct(data.currentLoad)}` },
      dots: data.breakEvens.filter((b) => b.load <= 1).map((b) => ({ x: b.load, y: b.monthly, label: pct(b.load) })),
      hoverTitle: (x) => `Average load ${pct(x)}`,
      aria: `Monthly cost by average load for ${lines.map((l) => l.name).join(', ')} (${SCOPE_NAME[scope]})`,
    });
    plot.append(chart.svg);
    lineLegend(lines, chart.emphasise);

    const hasStandard = data.lines.some((l) => l.option.offer === 'standard');
    if (!data.lines.some((l) => l.pricing)) note.textContent = `Provisioned is not offered in ${SCOPE_NAME[scope]} for this model and region.`;
    else if (!hasStandard) note.textContent = `No Standard deployment in ${SCOPE_NAME[scope]}, so there is no break-even to show.`;
    else if (!data.breakEvens.length) note.textContent = 'Standard costs nothing at this workload, so there is no break-even.';
    else {
      note.append('Break-even vs. Standard: ', ...data.breakEvens.flatMap((b, i) => [
        i ? ' · ' : '',
        h('span', { class: b.load <= 1 ? 'good' : 'muted' },
          `${TERM_NAME[b.pricing].toLowerCase()} ${b.load <= 1 ? `above ${pct(b.load)} load` : `never (needs ${pct(b.load)})`}`),
      ]));
    }
  }

  /* ---------- C: monthly cost by peak volume ---------- */

  function renderVolume(c: ChartsContext, width: number, height: number, scope: Scope) {
    const w = c.workload;
    const cur = c.currency;
    // An odd sample count puts the current peak exactly on the middle sample, so hovering "now" matches the tree.
    const data = costVsVolume(c, scope, Math.min(601, Math.max(61, Math.round(width - 40))) | 1);
    if (!data) { empty('Enter a peak workload above 0 to see the cost by volume.'); return; }
    caption.textContent = `Monthly cost by peak TPM (log scales) at your ${pct(w.inputTpm / data.currentTpm)} input share, cache rate, load and hours. PTUs step with the minimum and increment.`;
    const drawable = data.lines.filter((l) => l.points.every((p) => p.monthly > 0));
    if (!drawable.length) { empty('Every option costs 0 at this workload (average load or hours is 0).'); return; }
    const values = drawable.flatMap((l) => l.points.map((p) => p.monthly));
    const [y0, y1] = decadeDomain(Math.min(...values), Math.max(...values));
    let yTicks = logTicks(y0, y1);
    if (yTicks.length > 6) yTicks = yTicks.filter((_, i) => (yTicks.length - 1 - i) % 2 === 0);
    const n = data.lines[0].points.length;
    const span = Math.log(data.maxTpm / data.minTpm);
    const idx = (x: number) => Math.min(n - 1, Math.max(0, Math.round((Math.log(x / data.minTpm) / span) * (n - 1))));
    const lines: LineSpec[] = drawable.map((l) => ({
      key: l.key,
      leafId: l.option.id,
      name: lineName(l.option, l.pricing),
      cls: l.option.offer,
      dash: l.pricing ? TERM_DASH[l.pricing] : undefined,
      bold: !!l.pricing && l.selected,
      pts: l.points.map((p) => [p.tpm, p.monthly] as [number, number]),
      step: !!l.pricing,
      at: (x: number) => l.points[idx(x)].monthly,
      info: l.pricing ? (x: number) => `${num(l.points[idx(x)].ptus ?? 0, 0)} PTU` : undefined,
    }));
    const crossings = data.crossings.filter((cr) => !cr.fromStart && drawable.some((l) => l.key === cr.key));
    const chart = lineChart({
      width, height: Math.max(140, height), currency: cur, lines,
      x: { log: true, min: data.minTpm, max: data.maxTpm, ticks: logTicks(data.minTpm, data.maxTpm), fmt: compactTokens },
      y: { log: true, min: y0, max: y1, ticks: yTicks, fmt: (v) => compactMoney(v, cur) },
      marker: { x: data.currentTpm, label: 'now' },
      dots: crossings.map((cr) => ({ x: cr.tpm, y: cr.monthly })),
      snap: (x) => data.lines[0].points[idx(x)].tpm,
      hoverTitle: (x) => `Peak ${roundTokens(x, 3)} TPM`,
      aria: `Monthly cost by peak TPM for ${lines.map((l) => l.name).join(', ')} (${SCOPE_NAME[scope]})`,
    });
    plot.append(chart.svg);
    lineLegend(lines, chart.emphasise);

    const ptuLines = drawable.filter((l) => l.pricing);
    if (!ptuLines.length) note.textContent = `Provisioned is not offered in ${SCOPE_NAME[scope]} for this model and region.`;
    else if (!drawable.some((l) => l.option.offer === 'standard')) note.textContent = `No Standard deployment in ${SCOPE_NAME[scope]} to compare with.`;
    else {
      note.append('Provisioned stays below Standard: ', ...ptuLines.flatMap((l, i) => {
        const cr = data.crossings.find((x) => x.key === l.key);
        const text = cr ? (cr.fromStart ? 'across the range' : `from ≈ ${roundTokens(cr.tpm, 2)} TPM`) : 'not in this range';
        return [i ? ' · ' : '', h('span', { class: cr ? 'good' : 'muted' }, `${TERM_NAME[l.pricing!].toLowerCase()} ${text}`)];
      }));
    }
    const skipped = data.lines.filter((l) => !drawable.includes(l));
    if (skipped.length) note.append(h('div', {}, `Not drawn (0 at this workload): ${skipped.map((l) => lineName(l.option, l.pricing)).join(', ')}.`));
  }

  /* ---------- D: what the monthly price is made of ---------- */

  function renderBreakdown(c: ChartsContext, width: number, height: number) {
    const cur = c.currency;
    const d = c.workload.discount;
    const rows = costBreakdown(c);
    caption.textContent = d > 0
      ? `What your monthly price is made of. Hatched = your ${pct(d, 1)} discount, so the whole bar is the list price.`
      : 'What your monthly price is made of, by token type.';
    const kinds = new Set<SegKind>();
    const bars: BarRow[] = rows.map((r) => {
      const res = r.option.result;
      const cached = r.segments.some((x) => x.kind === 'cachedInput' || x.kind === 'cacheWrite');
      const segs: BarSeg[] = r.segments.map((x) => { kinds.add(x.kind); return { value: x.value, cls: SEG[x.kind].cls }; });
      const discounted = r.discount > 1e-9;
      if (discounted) { kinds.add('discount'); segs.push({ value: r.discount, cls: SEG.discount.cls }); }
      const segName = (k: BreakdownSegment['kind']) =>
        k === 'ptu' && res.kind === 'ptu' ? `${num(res.ptus, 0)} PTU · ${TERM_NAME[res.selectedPricing].toLowerCase()}`
          : k === 'input' && cached ? 'Input (uncached)'
            : k === 'cacheWrite' ? `Cache writes (${TTL_NAME[c.workload.cacheTtl]})` : SEG[k].name;
      return {
        label: shortName(r.option),
        segments: segs,
        value: money(r.monthly, cur),
        leafId: r.option.id,
        aria: `${fullName(r.option)}: ${money(r.monthly, cur)} per month`,
        tip: {
          title: fullName(r.option),
          rows: [
            ...r.segments.map((x) => ({ label: segName(x.kind), value: money(x.value, cur), sw: boxSwatch(SEG[x.kind].cls) })),
            ...(discounted ? [{ label: `Discount (${pct(d, 1)})`, value: `− ${money(r.discount, cur)}`, sw: boxSwatch(SEG.discount.cls) }] : []),
            { label: 'List price / month', value: money(r.list, cur), cls: 'sep' },
            { label: 'Your price / month', value: money(r.monthly, cur), cls: 'hot' },
          ],
          note: res.kind === 'ptu' && res.selectedPricing !== 'hourly' && d > 0 ? 'Reservations are billed at list price; the discount does not apply.' : undefined,
        },
      };
    });
    plot.append(barChart(bars, width, Math.max(...rows.map((r) => r.list)), height, true));
    for (const k of SEG_ORDER) if (kinds.has(k)) legend.append(legendItem(boxSwatch(SEG[k].cls), k === 'discount' ? 'Your discount' : SEG[k].name));
  }

  /* ---------- E: Provisioned hourly vs. reservations ---------- */

  function renderPtu(c: ChartsContext, width: number, height: number) {
    const cur = c.currency;
    const w = c.workload;
    const d = w.discount;
    const rows = ptuTerms(c);
    if (!rows.length) { empty('Provisioned (PTU) is not available for this model in this region.'); return; }
    caption.textContent = `The same PTUs a month: hourly × ${num(w.hoursPerMonth, 0)} h${d > 0 ? ` at −${pct(d, 1)}` : ''} vs. 1-month and 1-year reservations at list price. % = saving vs. hourly.`;
    const bars: BarRow[] = [];
    for (const r of rows) {
      const tip: Tip = {
        title: fullName(r.option),
        rows: [
          { label: 'PTUs', value: num(r.ptus, 0) },
          { label: 'Rate', value: `${money(r.hourlyRate, cur, { precise: true })} / PTU / h` },
          ...r.terms.map((t) => ({
            label: t.pricing === 'hourly' ? `Hourly × ${num(w.hoursPerMonth, 0)} h` : TERM_NAME[t.pricing],
            value: t.monthly === null ? 'not published' : `${money(t.monthly, cur)}${t.savings !== null ? ` (${signedPct(t.savings)})` : ''}`,
            cls: t.monthly === null ? 'warn' : t.selected ? 'hot' : '',
          })),
        ],
        note: d > 0 ? `Hourly includes your ${pct(d, 1)} discount; reservations are at list price.` : undefined,
      };
      bars.push({ header: true, label: `${SCOPE_NAME[r.option.scope]} · ${num(r.ptus, 0)} PTU · ${money(r.hourlyRate, cur, { precise: true })} / PTU / h`, segments: [], leafId: r.option.id, tip });
      for (const t of r.terms) {
        bars.push({
          label: TERM_NAME[t.pricing],
          indent: true,
          bold: t.selected,
          segments: t.monthly !== null ? [{ value: t.monthly, cls: `f-term-${t.pricing}` }] : [],
          value: t.monthly !== null ? money(t.monthly, cur) : 'no res. price',
          valueCls: t.monthly === null ? 'warn' : undefined,
          extra: t.savings !== null ? signedPct(t.savings) : undefined,
          extraCls: t.savings !== null && t.savings < 0 ? 'warn' : 'good',
          outline: t.selected ? 'sel' : undefined,
          leafId: r.option.id,
          aria: `${fullName(r.option)}, ${TERM_NAME[t.pricing]}: ${t.monthly !== null ? `${money(t.monthly, cur)} per month` : 'no reservation price published'}`,
          tip,
        });
      }
    }
    plot.append(barChart(bars, width, Math.max(...rows.flatMap((r) => r.terms.map((t) => t.monthly ?? 0))), height));
    note.textContent = 'Outlined = the pricing the tree uses (stage 3, PTU reservation).';
  }

  /* ---------- F: Retail list prices ---------- */

  function renderList(c: ChartsContext, width: number, height: number) {
    const cur = c.currency;
    const d = c.workload.discount;
    const rows = listUnitPrices(c);
    if (!rows.length) { empty('No pay-as-you-go option is published for this model in this region.'); return; }
    caption.textContent = `Retail list price per 1M tokens${c.workload.context === 'long' ? ' (long context)' : ''}, before your discount.`;
    const known = (v: number | null): v is number => v !== null;
    const writes = rows.some((r) => r.cacheWrite !== null);
    const writeLabel = `Cache write (${TTL_NAME[c.workload.cacheTtl]})`;
    const axis = niceAxis(Math.max(...rows.flatMap((r) => [r.input, r.cachedInput, r.cacheWrite, r.output].filter(known))), 4);
    // Like the bar charts, the rows share the plot height (18-46 px); the axis labels take the last 17 px.
    const rowH = Math.max(18, Math.min(46, Math.floor((height - 19) / rows.length)));
    const mr = rowH >= 26 ? 5 : 4;
    const top = 1;
    const labelW = Math.ceil(Math.max(...rows.map((r) => textWidth(shortName(r.option), 'bar-label')))) + 8;
    const sx = linearScale(0, axis.max, labelW + 4, width - 12);
    const bottom = top + rows.length * rowH;
    const H = bottom + 17;
    const svg = s('svg', { class: 'dots', viewBox: `0 0 ${width} ${H}`, width, height: H, role: 'group', 'aria-label': caption.textContent });
    const grid = s('g', { class: 'grid' });
    for (const t of axis.ticks) {
      grid.append(s('line', { x1: sx(t), x2: sx(t), y1: top, y2: bottom }));
      svg.append(s('text', { class: 'axis', x: sx(t), y: bottom + 13, 'text-anchor': 'middle' }, compactMoney(t, cur)));
    }
    svg.append(grid);
    rows.forEach((r, i) => {
      const y = top + i * rowH;
      const cy = y + rowH / 2;
      const vals = [r.input, r.cachedInput, r.cacheWrite, r.output].filter(known);
      const precise = (v: number | null) => (v === null ? 'not published' : money(v, cur, { precise: true }));
      const yours = (v: number | null) => (v === null ? '–' : money(v * (1 - d), cur, { precise: true }));
      const g = s('g', {
        class: 'bar-row', tabindex: 0, role: 'img',
        'aria-label': `${fullName(r.option)}: input ${precise(r.input)}, cached input ${precise(r.cachedInput)}${writes ? `, ${writeLabel.toLowerCase()} ${precise(r.cacheWrite)}` : ''}, output ${precise(r.output)} per 1M tokens`,
      },
      s('rect', { class: 'hit', x: 0, y, width, height: rowH, rx: 4 }),
      s('text', { class: 'bar-label', x: labelW - 2, y: cy, dy: '0.35em', 'text-anchor': 'end' }, shortName(r.option)),
      s('line', { class: 'track', x1: sx(Math.min(...vals)), x2: sx(Math.max(...vals)), y1: cy, y2: cy }));
      if (r.cachedInput !== null) g.append(marker('diamond', sx(r.cachedInput), cy, 'mk f-cached', mr));
      if (r.input !== null) g.append(marker('circle', sx(r.input), cy, 'mk f-input', mr));
      if (r.cacheWrite !== null) g.append(marker('square', sx(r.cacheWrite), cy, 'mk f-write', mr));
      if (r.output !== null) g.append(marker('triangle', sx(r.output), cy, 'mk f-output', mr));
      attachHover(g, r.option.id, {
        title: fullName(r.option),
        rows: [
          { label: 'Input / 1M', value: precise(r.input), sw: shapeSwatch('circle', 'f-input') },
          { label: 'Cached input / 1M', value: precise(r.cachedInput), cls: r.cachedInput === null ? 'warn' : '', sw: shapeSwatch('diamond', 'f-cached') },
          ...(writes ? [{ label: `${writeLabel} / 1M`, value: precise(r.cacheWrite), cls: r.cacheWrite === null ? 'warn' : '', sw: shapeSwatch('square', 'f-write') }] : []),
          { label: 'Output / 1M', value: precise(r.output), sw: shapeSwatch('triangle', 'f-output') },
        ],
        note: d > 0 ? `After your ${pct(d, 1)} discount: ${[r.input, r.cachedInput, ...(writes ? [r.cacheWrite] : []), r.output].map(yours).join(' · ')}` : undefined,
      });
      svg.append(g);
    });
    plot.append(svg);
    legend.append(
      legendItem(shapeSwatch('circle', 'f-input'), 'Input'),
      legendItem(shapeSwatch('diamond', 'f-cached'), 'Cached input'),
      ...(writes ? [legendItem(shapeSwatch('square', 'f-write'), writeLabel)] : []),
      legendItem(shapeSwatch('triangle', 'f-output'), 'Output'),
    );
    const ptu = c.options.filter((o) => o.result.kind === 'ptu');
    if (ptu.length) {
      note.textContent = `Provisioned is billed per PTU-hour instead: ${ptu.map((o) => `${SCOPE_NAME[o.scope]} ${money(o.result.kind === 'ptu' ? o.result.hourlyRate : 0, cur, { precise: true })}`).join(' · ')} (list).`;
    }
  }

  /* ---------- tabs and rendering ---------- */

  function effectiveScope(c: ChartsContext): Scope {
    const has = (sc: Scope) => c.options.some((o) => o.scope === sc);
    return has(st.scope) ? st.scope : SCOPES.find(has) ?? st.scope;
  }

  function selectTab(id: ChartTab) {
    if (st.tab === id) return;
    st.tab = id;
    onState({ ...st });
    render();
  }

  function render() {
    count.textContent = ctx?.options.length ? `${ctx.options.length} deployment types` : '';
    tabButtons.forEach((b, i) => {
      const on = TABS[i].id === st.tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', `chart-tab-${st.tab}`);
    if (!st.open) return;
    // Wide, short panels put the caption, legend and note in a column beside the plot (.charts.side), so the plot keeps the height.
    root.classList.toggle('side', root.clientWidth >= 900 && root.clientWidth >= 2.6 * root.clientHeight);
    draw();
    // Drawing fills the caption, legend and note around the plot, so its final size is known only now. A third pass
    // covers a scrollbar that appears when the content is taller than the plot (very short windows).
    for (let pass = 0; pass < 2; pass++) {
      const w = plot.clientWidth;
      const hgt = plot.clientHeight;
      if (Math.abs(w - renderedWidth) <= 1 && Math.abs(hgt - renderedHeight) <= 2) break;
      draw(w, hgt);
    }
  }

  function draw(availW?: number, availH?: number) {
    resetHover();
    clear(plot);
    clear(legend);
    clear(note);
    caption.textContent = '';
    const scoped = st.tab === 'load' || st.tab === 'volume';
    scopeBar.hidden = !scoped || !ctx?.options.length;
    renderedWidth = availW ?? plot.clientWidth;
    renderedHeight = availH ?? plot.clientHeight;
    if (!ctx) { empty('Select a model and a region to see the charts.'); return; }
    if (!ctx.options.length) { empty('No deployment type is published for this model in this region.'); return; }
    const width = Math.max(220, Math.floor(renderedWidth || 288));
    const height = Math.max(110, Math.floor(renderedHeight || 200));
    const scope = effectiveScope(ctx);
    for (const b of scopeButtons) {
      const sc = b.dataset.scope as Scope;
      b.disabled = !ctx.options.some((o) => o.scope === sc);
      b.classList.toggle('on', sc === scope);
      b.setAttribute('aria-pressed', String(sc === scope));
    }
    switch (st.tab) {
      case 'perM': renderPerMillion(ctx, width, height); break;
      case 'load': renderLoad(ctx, width, height, scope); break;
      case 'volume': renderVolume(ctx, width, height, scope); break;
      case 'breakdown': renderBreakdown(ctx, width, height); break;
      case 'ptu': renderPtu(ctx, width, height); break;
      case 'list': renderList(ctx, width, height); break;
    }
  }

  applyOpen();
  return {
    root,
    update(next) {
      ctx = next;
      render();
    },
  };
}
