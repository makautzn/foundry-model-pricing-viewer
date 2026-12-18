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

export function pct(v: number, digits = 0): string {
  return `${num(v * 100, digits)}%`;
}

export function dateOnly(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '–';
}
