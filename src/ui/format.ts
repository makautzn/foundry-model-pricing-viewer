// German number format: dot as thousands separator, comma as decimal separator.
export const LOCALE = 'de-DE';

export function money(v: number, currency: string, opts: { precise?: boolean } = {}): string {
  const abs = Math.abs(v);
  let min = 0;
  let max = 0;
  if (opts.precise || abs < 100) {
    min = 2;
    max = abs > 0 && abs < 1 ? 4 : 2;
    if (opts.precise && abs > 0 && abs < 0.01) max = 6;
  }
  return new Intl.NumberFormat(LOCALE, { style: 'currency', currency, minimumFractionDigits: min, maximumFractionDigits: max }).format(v);
}

export function num(v: number, digits = 2): string {
  return v.toLocaleString(LOCALE, { maximumFractionDigits: digits, useGrouping: true });
}

export function compactTokens(v: number): string {
  if (v >= 1e9) return `${num(v / 1e9)}B`;
  if (v >= 1e6) return `${num(v / 1e6)}M`;
  if (v >= 1e3) return `${num(v / 1e3)}K`;
  return num(v);
}

/** Short money for chart axes, with the same K / M / B suffixes as compactTokens: 2,5 $, 950 $, 18,4K $, 1,2M $. */
export function compactMoney(v: number, currency: string): string {
  const abs = Math.abs(v);
  const [div, suffix] = abs >= 1e9 ? [1e9, 'B'] : abs >= 1e6 ? [1e6, 'M'] : abs >= 1e3 ? [1e3, 'K'] : [1, ''];
  const scaled = v / div;
  const digits = suffix ? (Math.abs(scaled) < 10 ? 1 : 0) : abs < 10 ? 2 : abs < 100 ? 1 : 0;
  const parts = new Intl.NumberFormat(LOCALE, { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: digits }).formatToParts(scaled);
  let last = -1;
  parts.forEach((p, i) => { if (p.type === 'integer' || p.type === 'fraction') last = i; });
  return parts.map((p, i) => (i === last ? p.value + suffix : p.value)).join('');
}

export function pct(v: number, digits = 0): string {
  return `${num(v * 100, digits)}%`;
}

export function dateOnly(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '–';
}
