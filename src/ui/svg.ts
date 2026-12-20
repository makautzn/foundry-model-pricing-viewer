export const SVG_NS = 'http://www.w3.org/2000/svg';

type Child = Node | string | number | null | undefined | false;

/** SVG counterpart of h(): creates an element in the SVG namespace. */
export function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | null | undefined> = {},
  ...children: Child[]
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export interface Scale {
  (v: number): number;
  invert(px: number): number;
}

export function linearScale(d0: number, d1: number, r0: number, r1: number): Scale {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  const f = ((v: number) => r0 + (v - d0) * k) as Scale;
  f.invert = (px) => (k === 0 ? d0 : d0 + (px - r0) / k);
  return f;
}

export function logScale(d0: number, d1: number, r0: number, r1: number): Scale {
  const l = linearScale(Math.log10(d0), Math.log10(d1), r0, r1);
  const f = ((v: number) => l(Math.log10(v))) as Scale;
  f.invert = (px) => 10 ** l.invert(px);
  return f;
}

/** A 0-based axis with round steps (1, 2, 2.5 or 5 × 10ⁿ) and at most maxSteps intervals that covers max. */
export function niceAxis(max: number, maxSteps = 4): { max: number; ticks: number[] } {
  if (!(max > 0)) return { max: 1, ticks: [0, 1] };
  const exp = Math.floor(Math.log10(max / maxSteps));
  for (const m of [1, 2, 2.5, 5, 10]) {
    const step = m * 10 ** exp;
    const n = Math.max(1, Math.ceil(max / step - 1e-9));
    if (n <= maxSteps) return { max: +(n * step).toPrecision(12), ticks: Array.from({ length: n + 1 }, (_, i) => +(i * step).toPrecision(12)) };
  }
  return { max, ticks: [0, max] };
}

/** Whole decades around [min, max], for a log axis. */
export function decadeDomain(min: number, max: number): [number, number] {
  const lo = 10 ** Math.floor(Math.log10(min));
  const hi = 10 ** Math.ceil(Math.log10(max));
  return [lo, hi > lo ? hi : lo * 10];
}

/** Powers of ten within [min, max]; with fewer than three decades also 2× and 5×. */
export function logTicks(min: number, max: number): number[] {
  const out: number[] = [];
  const few = Math.log10(max / min) < 3;
  for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) {
    for (const m of few ? [1, 2, 5] : [1]) {
      const v = m * 10 ** e;
      if (v >= min * (1 - 1e-9) && v <= max * (1 + 1e-9)) out.push(v);
    }
  }
  return out;
}
