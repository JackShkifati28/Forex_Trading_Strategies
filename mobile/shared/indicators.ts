// Indicator maths, shared by the server (strategies) and the app (charts).
// Every value on a candle uses only that candle and earlier ones.
export type Num = number | null;
export type Series = Num[];
export interface Bars { t: number[]; x: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[] } // t open time, x close time (ms)
type P = number[];
export interface Def { name: string; short: string; group: string; params: [string, number][]; on: 'price' | 'pane'; lines: [string, string][]; src?: boolean; fn: (b: Bars, p: P, c: number[]) => Record<string, Series> }

const map = (a: Series, f: (x: number, i: number) => Num): Series => a.map((x, i) => (x == null ? null : f(x, i)));
const two = (a: Series, b: Series, f: (x: number, y: number, i: number) => Num): Series => a.map((x, i) => (x == null || b[i] == null ? null : f(x, b[i] as number, i)));
const div = (x: number, y: number) => (y ? x / y : 0);
const int = (x: number) => Math.max(1, Math.round(x));

export function roll(a: Series, n: number, f: (w: number[]) => number): Series {
  n = int(n); const out: Series = [], w: number[] = [];
  for (const x of a) { if (x == null) { w.length = 0; out.push(null); continue; } w.push(x); if (w.length > n) w.shift(); out.push(w.length === n ? f(w) : null); }
  return out;
}
export function sum(a: Series, n: number): Series {
  n = int(n); const out: Series = []; let s = 0, k = 0;
  a.forEach((x, i) => { if (x == null) { s = 0; k = 0; out.push(null); return; } s += x; k++; if (k > n) { s -= a[i - n] as number; k = n; } out.push(k === n ? s : null); });
  return out;
}
export const sma = (a: Series, n: number): Series => { n = int(n); return sum(a, n).map((x) => (x == null ? null : x / n)); };
// Same as pandas ewm(span=n, adjust=False): starts from the first value, with no warm-up gap.
export function ema(a: Series, n: number, k = 2 / (int(n) + 1)): Series { let e: Num = null; return a.map((x) => { if (x == null) return e; e = e == null ? x : e + k * (x - e); return e; }); }
export const rma = (a: Series, n: number): Series => ema(a, n, 1 / int(n));
export const wma = (a: Series, n: number): Series => roll(a, n, (w) => { let s = 0; w.forEach((x, i) => { s += x * (i + 1); }); return s / (w.length * (w.length + 1) / 2); });
export const stdev = (a: Series, n: number): Series => roll(a, n, (w) => { const m = w.reduce((s, x) => s + x, 0) / w.length; return Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / w.length); });
const hi = (a: Series, n: number) => roll(a, n, (w) => Math.max(...w));
const lo = (a: Series, n: number) => roll(a, n, (w) => Math.min(...w));
const chg = (a: Series, n = 1): Series => a.map((x, i) => (x == null || i < n || a[i - n] == null ? null : x - (a[i - n] as number)));
const tr = (b: Bars): Series => b.c.map((_, i) => (i ? Math.max(b.h[i] - b.l[i], Math.abs(b.h[i] - b.c[i - 1]), Math.abs(b.l[i] - b.c[i - 1])) : b.h[i] - b.l[i]));
const hl2 = (b: Bars): Series => b.h.map((x, i) => (x + b.l[i]) / 2);
const hlc3 = (b: Bars): Series => b.h.map((x, i) => (x + b.l[i] + b.c[i]) / 3);
const cum = (a: Series): Series => { let s = 0; return a.map((x) => (s += x ?? 0)); };
const shift = (a: Series, n: number): Series => a.map((_, i) => (i >= n ? a[i - n] : null));
const stoch = (c: Series, h: Series, l: Series, n: number): Series => { const H = hi(h, n), L = lo(l, n); return c.map((x, i) => (x == null || H[i] == null || L[i] == null ? null : H[i] === L[i] ? 50 : 100 * (x - (L[i] as number)) / ((H[i] as number) - (L[i] as number)))); };
const rsi = (c: Series, n: number): Series => { const d = chg(c), G = rma(map(d, (x) => Math.max(0, x)), n), D = rma(map(d, (x) => Math.max(0, -x)), n), s = d.findIndex((x) => x != null); return two(G, D, (g, e, i) => (i < s + n - 1 ? null : e === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / e))); };
const band = (m: Series, w: Series, k: number) => ({ u: two(m, w, (x, y) => x + k * y), l: two(m, w, (x, y) => x - k * y), m });
const lin = (a: Series, n: number, off = 0): Series => roll(a, n, (w) => { const m = w.length, sx = m * (m - 1) / 2, sxx = (m - 1) * m * (2 * m - 1) / 6; let sy = 0, sxy = 0; w.forEach((y, x) => { sy += y; sxy += x * y; }); const k = m > 1 ? (m * sxy - sx * sy) / (m * sxx - sx * sx) : 0; return (sy - k * sx) / m + k * (m - 1 - off); });
const pdm = (b: Bars, n: number) => { const up = chg(b.h), dn = map(chg(b.l), (x) => -x), T = rma(tr(b), n), A = rma(two(up, dn, (u, d) => (u > d && u > 0 ? u : 0)), n), B = rma(two(up, dn, (u, d) => (d > u && d > 0 ? d : 0)), n); return { a: two(A, T, (x, y) => 100 * div(x, y)), b: two(B, T, (x, y) => 100 * div(x, y)) }; };
const mfv = (b: Bars): Series => b.c.map((c, i) => div((c - b.l[i]) - (b.h[i] - c), b.h[i] - b.l[i]) * b.v[i]);
const day = (t: number) => Math.floor((t + 2 * 36e5) / 864e5); // trading day, turning over at 22:00 UTC
const U: [string, string] = ['u', 'upper band'], L: [string, string] = ['l', 'lower band'], M: [string, string] = ['m', 'middle line'], V: [string, string] = ['v', ''];
const N = (d: number): [string, number][] => [['Length', d]];

const G1 = 'Moving averages and bands', G2 = 'Trend', G3 = 'Momentum', G4 = 'Volatility', G5 = 'Volume';
const D = (name: string, short: string, group: string, params: [string, number][], on: 'price' | 'pane', lines: [string, string][], fn: Def['fn'], src = false): Def => ({ name, short, group, params, on, lines, fn, src });

export const INDICATORS: Record<string, Def> = {
  BB: D('Bollinger Bands', 'Bollinger', G1, [['Length', 30], ['Standard deviations', 2]], 'price', [U, L, M], (b, p, c) => band(sma(c, p[0]), stdev(c, p[0]), p[1]), true),
  EMA: D('Exponential moving average', 'EMA', G1, N(20), 'price', [V], (b, p, c) => ({ v: ema(c, p[0]) }), true),
  SMA: D('Simple moving average', 'SMA', G1, N(50), 'price', [V], (b, p, c) => ({ v: sma(c, p[0]) }), true),
  WMA: D('Weighted moving average', 'WMA', G1, N(9), 'price', [V], (b, p, c) => ({ v: wma(c, p[0]) }), true),
  KC: D('Keltner Channels', 'Keltner', G1, [['Length', 20], ['Multiplier', 2]], 'price', [U, L, M], (b, p, c) => band(ema(c, p[0]), ema(tr(b), p[0]), p[1]), true),
  DC: D('Donchian Channels', 'Donchian', G1, N(20), 'price', [U, L, M], (b, p) => { const u = hi(b.h, p[0]), l = lo(b.l, p[0]); return { u, l, m: two(u, l, (x, y) => (x + y) / 2) }; }),
  DEMA: D('Double EMA', 'DEMA', G1, N(9), 'price', [V], (b, p, c) => { const e = ema(c, p[0]); return { v: two(e, ema(e, p[0]), (x, y) => 2 * x - y) }; }, true),
  TEMA: D('Triple EMA', 'TEMA', G1, N(9), 'price', [V], (b, p, c) => { const e = ema(c, p[0]), f = ema(e, p[0]), g = ema(f, p[0]); return { v: e.map((x, i) => 3 * (x as number) - 3 * (f[i] as number) + (g[i] as number)) }; }, true),
  HMA: D('Hull moving average', 'Hull', G1, N(9), 'price', [V], (b, p, c) => ({ v: wma(two(wma(c, Math.floor(p[0] / 2)), wma(c, p[0]), (x, y) => 2 * x - y), Math.floor(Math.sqrt(p[0]))) }), true),
  SMMA: D('Smoothed moving average', 'SMMA', G1, N(7), 'price', [V], (b, p, c) => ({ v: rma(c, p[0]) }), true),
  VWMA: D('Volume-weighted moving average', 'VWMA', G1, N(20), 'price', [V], (b, p, c) => ({ v: two(sum(c.map((x, i) => x * b.v[i]), p[0]), sum(b.v, p[0]), (x, y) => (y ? x / y : null)) }), true),
  LSMA: D('Least squares moving average', 'LSMA', G1, [['Length', 25], ['Offset', 0]], 'price', [V], (b, p, c) => ({ v: lin(c, p[0], Math.round(p[1])) }), true),
  ALMA: D('Arnaud Legoux moving average', 'ALMA', G1, [['Length', 9], ['Offset', .85], ['Sigma', 6]], 'price', [V], (b, p, c) => ({ v: roll(c, p[0], (w) => { const m = p[1] * (w.length - 1), s = w.length / (p[2] || 1); let a = 0, k = 0; w.forEach((x, i) => { const g = Math.exp(-((i - m) ** 2) / (2 * s * s)); a += x * g; k += g; }); return a / k; }) }), true),
  KAMA: D('Kaufman adaptive moving average', 'KAMA', G1, [['Length', 10], ['Fast length', 2], ['Slow length', 30]], 'price', [V], (b, p, c) => { const n = int(p[0]), path = sum(map(chg(c), Math.abs), n), f = 2 / (p[1] + 1), s = 2 / (p[2] + 1); let k: Num = null; return { v: c.map((x, i) => { if (path[i] == null) return null; const e = div(Math.abs(x - c[i - n]), path[i] as number), a = (e * (f - s) + s) ** 2; k = k == null ? x : k + a * (x - k); return k; }) }; }, true),
  MCG: D('McGinley Dynamic', 'McGinley', G1, N(14), 'price', [V], (b, p, c) => { let m: Num = null; return { v: c.map((x) => { m = m == null ? x : m + (x - m) / (p[0] * (x / m) ** 4); return m; }) }; }, true),
  MAX: D('Moving average cross', 'MA cross', G1, [['Fast length', 9], ['Slow length', 21]], 'price', [['a', 'fast line'], ['b', 'slow line']], (b, p, c) => ({ a: sma(c, p[0]), b: sma(c, p[1]) }), true),
  ENV: D('Envelopes', 'Envelopes', G1, [['Length', 20], ['Percent', 1]], 'price', [U, L, M], (b, p, c) => { const m = sma(c, p[0]); return { u: map(m, (x) => x * (1 + p[1] / 100)), l: map(m, (x) => x * (1 - p[1] / 100)), m }; }, true),
  PC: D('Price channel', 'Price channel', G1, N(20), 'price', [U, L], (b, p) => ({ u: shift(hi(b.h, p[0]), 1), l: shift(lo(b.l, p[0]), 1) })),

  ICH: D('Ichimoku Cloud', 'Ichimoku', G2, [['Conversion', 9], ['Base', 26], ['Span B', 52], ['Displacement', 26]], 'price', [['a', 'conversion line'], ['b', 'base line'], ['c', 'span A'], ['d', 'span B']], (b, p) => { const mid = (n: number) => two(hi(b.h, n), lo(b.l, n), (x, y) => (x + y) / 2), a = mid(p[0]), e = mid(p[1]), k = Math.max(0, int(p[3]) - 1); return { a, b: e, c: shift(two(a, e, (x, y) => (x + y) / 2), k), d: shift(mid(p[2]), k) }; }),
  SAR: D('Parabolic SAR', 'SAR', G2, [['Start', .02], ['Step', .02], ['Maximum', .2]], 'price', [V], (b, p) => { const v: Series = []; let up = true, a = p[0], ep = b.h[0], s = b.l[0]; for (let i = 0; i < b.c.length; i++) { if (i < 1) { v.push(null); continue; } s += a * (ep - s); if (up) s = Math.min(s, b.l[i - 1], b.l[Math.max(0, i - 2)]); else s = Math.max(s, b.h[i - 1], b.h[Math.max(0, i - 2)]); if (up ? b.l[i] < s : b.h[i] > s) { up = !up; s = ep; ep = up ? b.h[i] : b.l[i]; a = p[0]; } else if (up ? b.h[i] > ep : b.l[i] < ep) { ep = up ? b.h[i] : b.l[i]; a = Math.min(p[2], a + p[1]); } v.push(s); } return { v }; }),
  ST: D('Supertrend', 'Supertrend', G2, [['Length', 10], ['Multiplier', 3]], 'price', [V], (b, p) => { const a = rma(tr(b), p[0]), m = hl2(b); let u = 0, l = 0, up = true; return { v: b.c.map((c, i) => { const w = p[1] * (a[i] as number), nu = (m[i] as number) + w, nl = (m[i] as number) - w; if (!i) { u = nu; l = nl; return null; } u = nu < u || b.c[i - 1] > u ? nu : u; l = nl > l || b.c[i - 1] < l ? nl : l; up = up ? c >= l : c > u; return i < p[0] ? null : up ? l : u; }) }; }),
  ADX: D('Average Directional Index', 'ADX', G2, [['Smoothing', 14], ['Length', 14]], 'pane', [V], (b, p) => { const d = pdm(b, p[1]); return { v: rma(two(d.a, d.b, (x, y) => 100 * div(Math.abs(x - y), x + y)), p[0]) }; }),
  DMI: D('Directional Movement', 'DMI', G2, N(14), 'pane', [['a', '+DI'], ['b', '-DI']], (b, p) => pdm(b, p[0])),
  AROON: D('Aroon', 'Aroon', G2, N(14), 'pane', [['a', 'up'], ['b', 'down']], (b, p) => { const n = int(p[0]); return { a: roll(b.h, n + 1, (w) => 100 * w.lastIndexOf(Math.max(...w)) / n), b: roll(b.l, n + 1, (w) => 100 * w.lastIndexOf(Math.min(...w)) / n) }; }),
  VTX: D('Vortex', 'Vortex', G2, N(14), 'pane', [['a', '+VI'], ['b', '-VI']], (b, p) => { const T = sum(tr(b), p[0]), f = (x: number[], y: number[]) => two(sum(x.map((z, i) => (i ? Math.abs(z - y[i - 1]) : null)), p[0]), T, (q, r) => div(q, r)); return { a: f(b.h, b.l), b: f(b.l, b.h) }; }),
  ALLI: D('Williams Alligator', 'Alligator', G2, [['Jaw', 13], ['Teeth', 8], ['Lips', 5]], 'price', [['a', 'jaw'], ['b', 'teeth'], ['c', 'lips']], (b, p) => { const m = hl2(b); return { a: shift(rma(m, p[0]), 8), b: shift(rma(m, p[1]), 5), c: shift(rma(m, p[2]), 3) }; }),
  FRAC: D('Williams Fractals', 'Fractals', G2, [['Candles each side', 2]], 'price', [['u', 'last high'], ['l', 'last low']], (b, p) => { const n = int(p[0]), f = (a: number[], s: number) => { let k: Num = null; return a.map((_, i) => { const q = i - n; if (q >= n) { let ok = true; for (let j = q - n; j <= i; j++) if (j !== q && s * a[j] >= s * a[q]) ok = false; if (ok) k = a[q]; } return k; }); }; return { u: f(b.h, 1), l: f(b.l, -1) }; }),
  CKS: D('Chande Kroll Stop', 'Chande Kroll', G2, [['ATR length', 10], ['Multiplier', 1], ['Stop length', 9]], 'price', [['a', 'long stop'], ['b', 'short stop']], (b, p) => { const a = rma(tr(b), p[0]); return { b: hi(two(hi(b.h, p[0]), a, (x, y) => x - p[1] * y), p[2]), a: lo(two(lo(b.l, p[0]), a, (x, y) => x + p[1] * y), p[2]) }; }),
  PIV: D('Pivot points', 'Pivots', G2, [], 'price', [['m', 'pivot'], ['a', 'resistance 1'], ['b', 'support 1'], ['c', 'resistance 2'], ['d', 'support 2']], (b) => { const o: Record<string, Series> = { m: [], a: [], b: [], c: [], d: [] }; let k = NaN, H = 0, Lw = 0, C = 0, r: number[] | null = null; b.t.forEach((t, i) => { const q = day(t); if (q !== k) { if (!isNaN(k)) { const m = (H + Lw + C) / 3; r = [m, 2 * m - Lw, 2 * m - H, m + H - Lw, m - H + Lw]; } k = q; H = b.h[i]; Lw = b.l[i]; } H = Math.max(H, b.h[i]); Lw = Math.min(Lw, b.l[i]); C = b.c[i]; 'mabcd'.split('').forEach((z, j) => o[z].push(r ? r[j] : null)); }); return o; }),
  LRC: D('Linear regression channel', 'Regression', G2, [['Length', 100], ['Deviations', 2]], 'price', [U, L, M], (b, p, c) => band(lin(c, p[0]), stdev(c, p[0]), p[1]), true),
  MASS: D('Mass Index', 'Mass Index', G2, N(10), 'pane', [V], (b, p) => { const e = ema(b.h.map((x, i) => x - b.l[i]), 9); return { v: sum(two(e, ema(e, 9), div), p[0]) }; }),
  TSX: D('Trend Strength Index', 'Trend strength', G2, N(14), 'pane', [V], (b, p, c) => ({ v: roll(c, p[0], (w) => { const n = w.length, mx = (n - 1) / 2, my = w.reduce((s, x) => s + x, 0) / n; let a = 0, q = 0, r = 0; w.forEach((y, x) => { a += (x - mx) * (y - my); q += (x - mx) ** 2; r += (y - my) ** 2; }); return div(a, Math.sqrt(q * r)); }) }), true),

  STOCH: D('Stochastic', 'Stochastic', G3, [['%K length', 7], ['%K smoothing', 10], ['%D smoothing', 3]], 'pane', [['k', '%K'], ['d', '%D']], (b, p) => { const k = sma(stoch(b.c, b.h, b.l, p[0]), p[1]); return { k, d: sma(k, p[2]) }; }),
  RSI: D('Relative Strength Index', 'RSI', G3, N(14), 'pane', [V], (b, p, c) => ({ v: rsi(c, int(p[0])) }), true),
  MACD: D('MACD', 'MACD', G3, [['Fast length', 12], ['Slow length', 26], ['Signal smoothing', 9]], 'pane', [['k', 'line'], ['d', 'signal']], (b, p, c) => { const k = two(ema(c, p[0]), ema(c, p[1]), (x, y) => x - y); return { k, d: ema(k, p[2]) }; }, true),
  CCI: D('Commodity Channel Index', 'CCI', G3, N(20), 'pane', [V], (b, p) => { const T = hlc3(b); return { v: roll(T, p[0], (w) => { const m = w.reduce((s, x) => s + x, 0) / w.length; return div(w[w.length - 1] - m, .015 * w.reduce((s, x) => s + Math.abs(x - m), 0) / w.length); }) }; }),
  WILLR: D('Williams %R', 'Williams %R', G3, N(14), 'pane', [V], (b, p) => ({ v: map(stoch(b.c, b.h, b.l, p[0]), (x) => x - 100) })),
  ROC: D('Rate of change', 'ROC', G3, N(9), 'pane', [V], (b, p, c) => ({ v: c.map((x, i) => (i < p[0] ? null : 100 * (x / c[i - int(p[0])] - 1))) }), true),
  SRSI: D('Stochastic RSI', 'Stoch RSI', G3, [['RSI length', 14], ['Stochastic length', 14], ['%K smoothing', 3], ['%D smoothing', 3]], 'pane', [['k', '%K'], ['d', '%D']], (b, p, c) => { const r = rsi(c, int(p[0])), k = sma(stoch(r, r, r, p[1]), p[2]); return { k, d: sma(k, p[3]) }; }, true),
  MOM: D('Momentum', 'Momentum', G3, N(10), 'pane', [V], (b, p, c) => ({ v: chg(c, int(p[0])) }), true),
  AO: D('Awesome Oscillator', 'Awesome', G3, [['Fast length', 5], ['Slow length', 34]], 'pane', [V], (b, p) => ({ v: two(sma(hl2(b), p[0]), sma(hl2(b), p[1]), (x, y) => x - y) })),
  AC: D('Accelerator Oscillator', 'Accelerator', G3, [['Fast length', 5], ['Slow length', 34]], 'pane', [V], (b, p) => { const a = two(sma(hl2(b), p[0]), sma(hl2(b), p[1]), (x, y) => x - y); return { v: two(a, sma(a, 5), (x, y) => x - y) }; }),
  CMO: D('Chande Momentum Oscillator', 'CMO', G3, N(9), 'pane', [V], (b, p, c) => { const d = chg(c); return { v: two(sum(d, p[0]), sum(map(d, Math.abs), p[0]), (x, y) => 100 * div(x, y)) }; }, true),
  CRSI: D('Connors RSI', 'Connors RSI', G3, [['RSI length', 3], ['Streak length', 2], ['Rank length', 100]], 'pane', [V], (b, p, c) => { let s = 0; const st = c.map((x, i) => (s = !i || x === c[i - 1] ? 0 : x > c[i - 1] ? Math.max(1, s + 1) : Math.min(-1, s - 1))), r = c.map((x, i) => (i ? x / c[i - 1] - 1 : null)), rank = roll(r, p[2] + 1, (w) => 100 * w.slice(0, -1).filter((x) => x < w[w.length - 1]).length / (w.length - 1)), A = rsi(c, int(p[0])), B = rsi(st, int(p[1])); return { v: rank.map((x, i) => (x == null || A[i] == null || B[i] == null ? null : (x + (A[i] as number) + (B[i] as number)) / 3)) }; }, true),
  COPP: D('Coppock Curve', 'Coppock', G3, [['WMA length', 10], ['Long rate of change', 14], ['Short rate of change', 11]], 'pane', [V], (b, p, c) => { const r = (n: number) => c.map((x, i) => (i < n ? null : 100 * (x / c[i - n] - 1))); return { v: wma(two(r(int(p[1])), r(int(p[2])), (x, y) => x + y), p[0]) }; }, true),
  DPO: D('Detrended Price Oscillator', 'DPO', G3, N(21), 'pane', [V], (b, p, c) => ({ v: two(c, shift(sma(c, p[0]), Math.floor(p[0] / 2) + 1), (x, y) => x - y) }), true),
  FISH: D('Fisher Transform', 'Fisher', G3, N(9), 'pane', [['k', 'line'], ['d', 'trigger']], (b, p) => { const m = hl2(b), s = stoch(m, m, m, p[0]); let v = 0, f = 0; const k = map(s, (x) => { v = Math.max(-.999, Math.min(.999, .66 * (x / 100 - .5) + .67 * v)); f = .5 * Math.log((1 + v) / (1 - v)) + .5 * f; return f; }); return { k, d: shift(k, 1) }; }),
  KST: D('Know Sure Thing', 'KST', G3, [['Rate 1', 10], ['Rate 2', 15], ['Rate 3', 20], ['Rate 4', 30]], 'pane', [['k', 'line'], ['d', 'signal']], (b, p, c) => { const r = p.slice(0, 4).map((n, j) => sma(c.map((x, i) => (i < int(n) ? null : 100 * (x / c[i - int(n)] - 1))), j === 3 ? 15 : 10)), k = c.map((_, i) => (r.some((q) => q[i] == null) ? null : r.reduce((s, q, j) => s + (j + 1) * (q[i] as number), 0))); return { k, d: sma(k, 9) }; }, true),
  PO: D('Price Oscillator', 'Price osc.', G3, [['Fast length', 10], ['Slow length', 21]], 'pane', [V], (b, p, c) => ({ v: two(ema(c, p[0]), ema(c, p[1]), (x, y) => 100 * (x - y) / y) }), true),
  RVGI: D('Relative Vigor Index', 'Relative Vigor', G3, N(10), 'pane', [['k', 'line'], ['d', 'signal']], (b, p) => { const sw = (a: Series) => a.map((x, i) => (i < 3 || a[i - 3] == null ? null : ((x as number) + 2 * (a[i - 1] as number) + 2 * (a[i - 2] as number) + (a[i - 3] as number)) / 6)), k = two(sum(sw(b.c.map((x, i) => x - b.o[i])), p[0]), sum(sw(b.h.map((x, i) => x - b.l[i])), p[0]), div); return { k, d: sw(k) }; }),
  RVI: D('Relative Volatility Index', 'Rel. Volatility', G3, N(10), 'pane', [V], (b, p, c) => { const s = stdev(c, p[0]), d = chg(c), a = ema(two(s, d, (x, y) => (y > 0 ? x : 0)), 14), e = ema(two(s, d, (x, y) => (y <= 0 ? x : 0)), 14); return { v: two(a, e, (x, y) => 100 * div(x, x + y)) }; }, true),
  SMII: D('SMI Ergodic', 'SMI Ergodic', G3, [['Short length', 5], ['Long length', 20], ['Signal length', 5]], 'pane', [['k', 'line'], ['d', 'signal']], (b, p, c) => { const d = chg(c), f = (a: Series) => ema(ema(a, p[1]), p[0]), k = two(f(d), f(map(d, Math.abs)), div); return { k, d: ema(k, p[2]) }; }, true),
  TRIX: D('TRIX', 'TRIX', G3, N(18), 'pane', [V], (b, p, c) => ({ v: map(chg(ema(ema(ema(c.map(Math.log), p[0]), p[0]), p[0])), (x) => 1e4 * x) }), true),
  TSI: D('True Strength Index', 'TSI', G3, [['Long length', 25], ['Short length', 13], ['Signal length', 13]], 'pane', [['k', 'line'], ['d', 'signal']], (b, p, c) => { const d = chg(c), f = (a: Series) => ema(ema(a, p[0]), p[1]), k = two(f(d), f(map(d, Math.abs)), (x, y) => 100 * div(x, y)); return { k, d: ema(k, p[2]) }; }, true),
  UO: D('Ultimate Oscillator', 'Ultimate', G3, [['Fast length', 7], ['Middle length', 14], ['Slow length', 28]], 'pane', [V], (b, p) => { const bp = b.c.map((x, i) => (i ? x - Math.min(b.l[i], b.c[i - 1]) : null)), T = tr(b).map((x, i) => (i ? x : null)), a = p.slice(0, 3).map((n) => two(sum(bp, n), sum(T, n), div)); return { v: a[2].map((x, i) => (x == null || a[0][i] == null || a[1][i] == null ? null : 100 * (4 * (a[0][i] as number) + 2 * (a[1][i] as number) + x) / 7)) }; }),
  BBP: D('Bull Bear Power', 'Bull Bear', G3, N(13), 'pane', [V], (b, p) => { const e = ema(b.c, p[0]); return { v: map(e, (x, i) => b.h[i] + b.l[i] - 2 * x) }; }),

  ATR: D('Average True Range', 'ATR', G4, N(14), 'pane', [V], (b, p) => ({ v: rma(tr(b), p[0]) })),
  PCTB: D('Bollinger %B', '%B', G4, [['Length', 20], ['Standard deviations', 2]], 'pane', [V], (b, p, c) => { const w = band(sma(c, p[0]), stdev(c, p[0]), p[1]); return { v: two(w.u, w.l, (u, l, i) => div(c[i] - l, u - l)) }; }, true),
  BBW: D('Bollinger BandWidth', 'BandWidth', G4, [['Length', 20], ['Standard deviations', 2]], 'pane', [V], (b, p, c) => ({ v: two(stdev(c, p[0]), sma(c, p[0]), (s, m) => 200 * p[1] * s / m) }), true),
  HV: D('Historical Volatility', 'Hist. volatility', G4, N(10), 'pane', [V], (b, p, c) => { const n = int(p[0]); return { v: map(stdev(c.map((x, i) => (i ? Math.log(x / c[i - 1]) : null)), n), (x) => 100 * x * Math.sqrt(252 * (n > 1 ? n / (n - 1) : 1))) }; }, true),
  SD: D('Standard deviation', 'Std. deviation', G4, N(20), 'pane', [V], (b, p, c) => ({ v: stdev(c, p[0]) }), true),
  CHV: D('Chaikin Volatility', 'Chaikin vol.', G4, [['EMA length', 10], ['Rate of change', 10]], 'pane', [V], (b, p) => { const e = ema(b.h.map((x, i) => x - b.l[i]), p[0]), n = int(p[1]); return { v: e.map((x, i) => (i < n ? null : 100 * div((x as number) - (e[i - n] as number), e[i - n] as number))) }; }),
  CHOP: D('Choppiness Index', 'Choppiness', G4, N(14), 'pane', [V], (b, p) => { const n = int(p[0]), H = hi(b.h, n), Lo = lo(b.l, n); return { v: map(sum(tr(b), n), (x, i) => (n < 2 || H[i] === Lo[i] ? null : 100 * Math.log10(x / ((H[i] as number) - (Lo[i] as number))) / Math.log10(n))) }; }),

  VOL: D('Volume', 'Volume', G5, [['Average length', 20]], 'pane', [V, ['d', 'average']], (b, p) => ({ v: b.v.slice(), d: sma(b.v, p[0]) })),
  OBV: D('On Balance Volume', 'OBV', G5, [['Average length', 9]], 'pane', [V, ['d', 'average']], (b, p) => { const v = cum(b.c.map((c, i) => (i ? Math.sign(c - b.c[i - 1]) * b.v[i] : 0))); return { v, d: sma(v, p[0]) }; }),
  AD: D('Accumulation/Distribution', 'Acc/Dist', G5, [], 'pane', [V], (b) => ({ v: cum(mfv(b)) })),
  CMF: D('Chaikin Money Flow', 'CMF', G5, N(20), 'pane', [V], (b, p) => ({ v: two(sum(mfv(b), p[0]), sum(b.v, p[0]), div) })),
  CHO: D('Chaikin Oscillator', 'Chaikin osc.', G5, [['Fast length', 3], ['Slow length', 10]], 'pane', [V], (b, p) => { const a = cum(mfv(b)); return { v: two(ema(a, p[0]), ema(a, p[1]), (x, y) => x - y) }; }),
  MFI: D('Money Flow Index', 'MFI', G5, N(14), 'pane', [V], (b, p) => { const T = hlc3(b), d = chg(T), f = (s: number) => sum(map(d, (x, i) => (s * x > 0 ? (T[i] as number) * b.v[i] : 0)), p[0]); return { v: two(f(1), f(-1), (x, y) => (x + y ? 100 * x / (x + y) : 50)) }; }),
  EOM: D('Ease of Movement', 'Ease of Mvt.', G5, [['Length', 14], ['Divisor', 10000]], 'pane', [V], (b, p) => ({ v: sma(map(chg(hl2(b)), (x, i) => p[1] * x * div(b.h[i] - b.l[i], b.v[i])), p[0]) })),
  EFI: D('Elder Force Index', 'Force Index', G5, N(13), 'pane', [V], (b, p) => ({ v: ema(map(chg(b.c), (x, i) => x * b.v[i]), p[0]) })),
  KVO: D('Klinger Oscillator', 'Klinger', G5, [['Fast length', 34], ['Slow length', 55], ['Signal length', 13]], 'pane', [['k', 'line'], ['d', 'signal']], (b, p) => { const s = map(chg(hlc3(b)), (x, i) => (x >= 0 ? b.v[i] : -b.v[i])), k = two(ema(s, p[0]), ema(s, p[1]), (x, y) => x - y); return { k, d: ema(k, p[2]) }; }),
  PVT: D('Price Volume Trend', 'PVT', G5, [], 'pane', [V], (b) => ({ v: cum(b.c.map((c, i) => (i ? (c / b.c[i - 1] - 1) * b.v[i] : 0))) })),
  VO: D('Volume Oscillator', 'Volume osc.', G5, [['Fast length', 5], ['Slow length', 10]], 'pane', [V], (b, p) => ({ v: two(ema(b.v, p[0]), ema(b.v, p[1]), (x, y) => 100 * div(x - y, y)) })),
  VWAP: D('VWAP', 'VWAP', G5, [], 'price', [V], (b) => { let k = NaN, a = 0, s = 0; const T = hlc3(b); return { v: b.t.map((t, i) => { const q = day(t); if (q !== k) { k = q; a = 0; s = 0; } a += (T[i] as number) * b.v[i]; s += b.v[i]; return s ? a / s : null; }) }; }),
  BOP: D('Balance of Power', 'Balance', G5, [], 'pane', [V], (b) => ({ v: b.c.map((c, i) => div(c - b.o[i], b.h[i] - b.l[i])) })),
};

export type Source = 'Close' | 'Open' | 'High' | 'Low';
export const source = (b: Bars, s?: Source) => (s === 'Open' ? b.o : s === 'High' ? b.h : s === 'Low' ? b.l : b.c);
const memo = new WeakMap<Bars, Map<string, Record<string, Series>>>();
export function calc(b: Bars, type: string, p: number[], src: Source = 'Close'): Record<string, Series> {
  let m = memo.get(b); if (!m) memo.set(b, (m = new Map()));
  const key = type + '|' + p.join() + '|' + src; let r = m.get(key);
  if (!r) { const d = INDICATORS[type]; if (!d) throw new Error('Unknown indicator ' + type); r = d.fn(b, d.params.map((q, i) => (Number.isFinite(p[i]) ? p[i] : q[1])), source(b, src)); if (m.size > 40) m.clear(); m.set(key, r); }
  return r;
}
