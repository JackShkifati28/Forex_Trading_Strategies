// Made-up prices, for trying the app without a server and for tests. Never mixed with real ones.
import type { Bars, Load, Tf } from './types.ts';
import type { Prices } from './service.ts';
import { MS } from './engine.ts';
const BASE: Record<string, number> = { USD_CNH: 7.05, EUR_USD: 1.17, GBP_USD: 1.33, USD_JPY: 156, AUD_USD: .66, USD_CAD: 1.38, USD_CHF: .8, NZD_USD: .58 };
export const SAMPLE_PAIRS = Object.keys(BASE);
const H = 36e5, WEEK = 168 * H, SUN = Date.UTC(2024, 0, 7, 22); // Sunday 22:00 UTC, when the week opens
const empty = (): Bars => ({ t: [], x: [], o: [], h: [], l: [], c: [], v: [] });
export function samplePrices(now: number, weeks = 260) {
  const w1 = Math.floor((now - SUN) / WEEK), w0 = w1 - weeks, hours: Record<string, Bars> = {}, memo: Record<string, Bars> = {};
  const hourly = (pair: string) => {
    if (hours[pair]) return hours[pair]; const k0 = SAMPLE_PAIRS.indexOf(pair); if (k0 < 0) throw new Error('No sample prices for ' + pair);
    let s = 9173 + k0 * 7919, x = 0, m = 0, v = 1, tr = 0; const k = k0 ? 1 : .45, r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; }, g = () => (r() + r() + r() + r() - 2) * 1.7, b = empty();
    for (let i = 0; i < (weeks + 1) * 120; i++) {
      const t = SUN + (w0 + Math.floor(i / 120)) * WEEK + (i % 120) * H; if (i % 260 === 0) tr = g() * .00007 * k;
      v = Math.max(.5, Math.min(2.2, v + g() * .05 + (1 - v) * .03)); const a = x; x += tr - x * .0006 - (x - m) * .012 + g() * .0007 * v * k; m += (x - m) * .012;
      const hi = Math.max(a, x) + r() * .0006 * v * k, lo = Math.min(a, x) - r() * .0006 * v * k, q = 800 + r() * 2400 * v; if (t + H > now) break;
      b.t.push(t); b.x.push(t + H); b.o.push(BASE[pair] * Math.exp(a)); b.c.push(BASE[pair] * Math.exp(x)); b.h.push(BASE[pair] * Math.exp(hi)); b.l.push(BASE[pair] * Math.exp(lo)); b.v.push(Math.round(q));
    }
    return (hours[pair] = b);
  };
  return (pair: string, tf: Tf): Bars => {
    const key = pair + tf; if (memo[key]) return memo[key]; const b = hourly(pair); if (tf === 'H1') return b; const r = empty();
    if (tf === 'M5' || tf === 'M15') { // split each hour evenly along its open, high, low, close
      const n = MS.H1 / MS[tf], from = Math.max(0, b.t.length - 1500); for (let i = from; i < b.t.length; i++) { const up = b.c[i] >= b.o[i], path = [b.o[i], up ? b.l[i] : b.h[i], up ? b.h[i] : b.l[i], b.c[i]], at = (q: number) => { const z = q * 3, j = Math.min(2, Math.floor(z)); return path[j] + (path[j + 1] - path[j]) * (z - j); }; for (let q = 0; q < n; q++) { const A = at(q / n), C = at((q + 1) / n), mid = [1, 2].filter((z) => z / 3 > q / n && z / 3 < (q + 1) / n).map((z) => path[z]); r.t.push(b.t[i] + q * MS[tf]); r.x.push(b.t[i] + (q + 1) * MS[tf]); r.o.push(A); r.c.push(C); r.h.push(Math.max(A, C, ...mid)); r.l.push(Math.min(A, C, ...mid)); r.v.push(Math.round(b.v[i] / n)); } }
      return (memo[key] = r);
    }
    const id = (t: number) => { if (tf === 'M') { const d = new Date(t + 2 * H); return d.getUTCFullYear() * 12 + d.getUTCMonth(); } return Math.floor((t - SUN) / MS[tf]); }; let last: number | null = null;
    for (let i = 0; i < b.t.length; i++) { const q = id(b.t[i]), j = r.t.length - 1; if (q !== last) { last = q; r.t.push(b.t[i]); r.x.push(tf === 'M' ? Date.UTC(Math.floor(q / 12), (q % 12) + 1, 1) - 2 * H : SUN + (q + 1) * MS[tf]); r.o.push(b.o[i]); r.h.push(b.h[i]); r.l.push(b.l[i]); r.c.push(b.c[i]); r.v.push(b.v[i]); } else { r.h[j] = Math.max(r.h[j], b.h[i]); r.l[j] = Math.min(r.l[j], b.l[i]); r.c[j] = b.c[i]; r.v[j] += b.v[i]; } }
    if (r.x[r.x.length - 1] > now) (Object.values(r) as number[][]).forEach((a) => a.pop()); // drop the candle still forming
    return (memo[key] = r);
  };
}
export class SamplePrices implements Prices {
  sample = true; private now: () => number; private first: number; private hour = 0; private get: Load = () => empty(); private seen = new Map<string, number>();
  constructor(now: () => number = Date.now) { this.now = now; this.first = Math.floor((now() - SUN) / WEEK); this.roll(); }
  private roll() { const h = Math.floor(this.now() / H); if (h !== this.hour) { this.hour = h; this.get = samplePrices(this.now(), 260 + Math.floor((this.now() - SUN) / WEEK) - this.first); } }
  async pairs() { return SAMPLE_PAIRS; }
  async ensure(pair: string, tfs: Tf[]) { this.roll(); let news = false; for (const tf of tfs) { const x = this.get(pair, tf).x, z = x[x.length - 1]; if (this.seen.get(pair + tf) !== z) { this.seen.set(pair + tf, z); news = true; } } return news; }
  async spreads(pairs: string[]) { return Object.fromEntries(pairs.map((p) => [p, p === 'USD_CNH' ? 9 : 1.5])); }
  load: Load = (pair, tf) => this.get(pair, tf);
  async quotes() { this.roll(); return SAMPLE_PAIRS.map((pair) => { const b = this.get(pair, 'H1'), z = b.c.length - 1; return { pair, price: b.c[z], at: b.x[z] }; }); }
}
