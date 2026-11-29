// Small, pure helpers for the admin charts (no chart library).

/** A round upper bound for an axis: 0.87 -> 1, 812 -> 1,000, 3,920 -> 4,000. */
export function niceMax(value) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return 1;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  for (const step of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    if (v <= step * base + 1e-9) return Number((step * base).toPrecision(6));
  }
  return 10 * base;
}

/**
 * Tick values from 0 to a round top, with a round step (1, 2, 2.5 or 5 × a power of ten):
 * 30 s -> 0 / 10 / 20 / 30 s, 1,000 -> 0 / 250 / 500 / 750 / 1,000, 5,000 -> 0 / 1,000 … 5,000.
 */
export function ticks(max, preferred = 4) {
  const top = niceMax(max);
  const nice = (step) => {
    const m = step / 10 ** Math.floor(Math.log10(step));
    return [1, 2, 2.5, 5, 10].some((n) => Math.abs(m - n) < 1e-9);
  };
  const count = [preferred, 5, 3, 6, 2].find((c) => nice(top / c)) || preferred;
  return Array.from({ length: count + 1 }, (_, i) => Number(((top * i) / count).toPrecision(6)));
}

/** Short axis label: 1,200 -> "1.2K", 12,000 -> "12K"; under 10,000 in full. */
export function compactNumber(value) {
  const v = Number(value) || 0;
  if (Math.abs(v) >= 10000) return `${Math.round(v / 1000)}K`;
  if (Math.abs(v) >= 1000 && Math.abs(v) % 1000 !== 0) return v.toLocaleString('en-US');
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Duration for people: 0.12 ms, 6 ms, 812 ms, 1.5 s, 30 s. */
export function formatMs(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return '—';
  if (v === 0) return '0';
  if (v >= 10000) return `${Math.round(v / 1000)} s`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)} s`;
  if (v >= 10) return `${Math.round(v)} ms`;
  if (v >= 1) return `${v.toFixed(1)} ms`;
  return `${v.toFixed(2)} ms`;
}

/** Running total: [1, 2, 3] -> [1, 3, 6]; null entries keep the previous total. */
export function cumulative(values) {
  let sum = 0;
  return values.map((v) => {
    sum += Number(v) || 0;
    return sum;
  });
}

/** Share of `part` in `whole`, 0..1. */
export function share(part, whole) {
  const p = Number(part) || 0;
  const w = Number(whole) || 0;
  return w > 0 ? Math.min(1, p / w) : 0;
}

export function percent(fraction, digits = 0) {
  return `${(fraction * 100).toFixed(digits)}%`;
}
