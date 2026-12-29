// OANDA v20 prices, kept in the local database so each candle is downloaded once.
import type { DatabaseSync } from 'node:sqlite'; import type { Bars, Tf } from '../shared/types.ts'; import type { Prices, Quote } from '../shared/service.ts'; import { marketOpen } from '../shared/service.ts'; import { MS, pip } from '../shared/engine.ts'; import { local } from '../shared/alerts.ts';
interface Candle { complete: boolean; volume: number; time: string; mid: { o: string; h: string; l: string; c: string } }
const G: Record<Tf, string> = { M5: 'M5', M15: 'M15', H1: 'H1', H4: 'H4', D: 'D', W: 'W', M: 'M' }, wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Months differ in length: a monthly candle closes at 5 PM in New York on the last day of its month. */
export function monthEnd(open: number) { const d = new Date(open + 3 * 864e5), t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - 3 * 36e5; return local('America/New_York', t).hour === 16 ? t + 36e5 : t; }
export class Oanda implements Prices {
  sample = false; private db: DatabaseSync; private token: string; private account: string; private base: string; private names: string[] | null = null; private mem = new Map<string, Bars>(); private retry = new Map<string, number>(); private wide = new Map<string, { v: number; at: number }>(); private locks = new Map<string, Promise<boolean>>(); private now: () => number;
  constructor(o: { db: DatabaseSync; token: string; account: string; base?: string; now?: () => number }) { this.db = o.db; this.token = o.token; this.account = o.account; this.base = o.base || 'https://api-fxpractice.oanda.com'; this.now = o.now || Date.now; }
  private async get<T>(path: string): Promise<T> {
    for (let i = 0; ; i++) {
      let r: Response; try { r = await fetch(this.base + path, { headers: { Authorization: 'Bearer ' + this.token, 'Accept-Datetime-Format': 'UNIX' }, signal: AbortSignal.timeout(20000) }); } catch { if (i < 2) { await wait(800 * 2 ** i); continue; } throw new Error('OANDA can\u2019t be reached'); }
      if (r.ok) return (await r.json()) as T; await r.body?.cancel();
      if ([429, 500, 502, 503, 504].includes(r.status) && i < 3) { await wait(800 * 2 ** i); continue; }
      throw new Error(r.status === 401 || r.status === 403 ? 'OANDA refused the login. The server needs a new access token' : 'OANDA answered with error ' + r.status);
    }
  }
  async pairs() { if (!this.names) { const r = await this.get<{ instruments: { name: string; type: string }[] }>(`/v3/accounts/${this.account}/instruments`); this.names = r.instruments.filter((i) => i.type === 'CURRENCY').map((i) => i.name).sort(); } return this.names; }
  async quotes(): Promise<Quote[]> { const p = await this.pairs(), r = await this.get<{ prices: { instrument: string; time: string; bids: { price: string }[]; asks: { price: string }[] }[] }>(`/v3/accounts/${this.account}/pricing?instruments=${encodeURIComponent(p.join(','))}`); return r.prices.filter((x) => x.bids?.length && x.asks?.length).map((x) => ({ pair: x.instrument, price: (Number(x.bids[0].price) + Number(x.asks[0].price)) / 2, at: Number(x.time) * 1000 })); }
  /** Each pair's average spread in pips over about four months, late-evening widening included. Measured once a day. */
  async spreads(pairs: string[]) {
    const out: Record<string, number> = {}, todo = [...pairs]; await Promise.all(Array.from({ length: 4 }, async () => { for (let p = todo.pop(); p; p = todo.pop()) { const old = this.wide.get(p); if (old && this.now() - old.at < 864e5) { out[p] = old.v; continue; } const x = await this.get<{ candles: { complete: boolean; bid: { c: string }; ask: { c: string } }[] }>(`/v3/instruments/${p}/candles?price=BA&granularity=H4&count=500`), a = x.candles.filter((c) => c.complete).map((c) => (Number(c.ask.c) - Number(c.bid.c)) / pip(p)); if (!a.length) throw new Error('OANDA has no spread for ' + p); out[p] = Math.round(10 * a.reduce((s, v) => s + v, 0) / a.length) / 10; this.wide.set(p, { v: out[p], at: this.now() }); } })); return out;
  }
  private put(pair: string, tf: Tf, cs: Candle[]) { const q = this.db.prepare('INSERT OR REPLACE INTO candles VALUES (?, ?, ?, ?, ?, ?, ?, ?)'); this.db.exec('BEGIN'); try { for (const c of cs) if (c.complete) q.run(pair, tf, Math.round(Number(c.time) * 1000), +c.mid.o, +c.mid.h, +c.mid.l, +c.mid.c, c.volume); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  /** Makes sure candles from `from` up to the latest closed one are stored. Returns true if new ones arrived. */
  ensure(pair: string, tfs: Tf[], from: number, to: number): Promise<boolean> { const go = async () => { let news = false; for (const tf of tfs) { const k = pair + tf, p = (this.locks.get(k) || Promise.resolve(false)).catch(() => false).then(() => this.fill(pair, tf, from, to)); this.locks.set(k, p); news = (await p) || news; } return news; }; return go(); }
  private async fill(pair: string, tf: Tf, from: number, to: number) {
    const k = pair + tf, now = this.now(), r = this.db.prepare('SELECT MIN(t) a, MAX(t) z FROM candles WHERE pair = ? AND tf = ?').get(pair, tf) as { a: number | null; z: number | null }, cov = (this.db.prepare('SELECT a FROM cover WHERE pair = ? AND tf = ?').get(pair, tf)?.a as number) ?? null; let news = false; from = Math.floor(from / 1000) * 1000;
    const page = async (start: number, stop: number, first: boolean) => { for (let s = start, f = first; ;) { const x = await this.get<{ candles: Candle[] }>(`/v3/instruments/${pair}/candles?price=M&granularity=${G[tf]}&count=5000&from=${s / 1000}&includeFirst=${f ? 'True' : 'False'}`), done = x.candles.filter((c) => c.complete); if (done.length) { this.put(pair, tf, done); news = true; } if (!x.candles.length || x.candles.length < 5000) return; s = Math.round(Number(x.candles[x.candles.length - 1].time) * 1000); f = false; if (s >= stop) return; } };
    if (r.z == null || cov == null) { await page(from, now, true); this.cover(pair, tf, from); }
    else {
      if (from < cov) { await page(from, r.a as number, true); this.cover(pair, tf, from); }
      // The newest stored candle opened at z, so the one after it closes two lengths later. Wait out weekends and quiet spells.
      const due = r.z + 2 * MS[tf] - (tf === 'M' ? 4 * 864e5 : tf === 'D' || tf === 'H4' ? 36e5 : 0); if (to >= now - 1000 && now >= due && now >= (this.retry.get(k) || 0)) { const n = news; news = false; await page(r.z, now, false); if (!news) this.retry.set(k, now + (marketOpen(now) ? Math.min(6e4, MS[tf] / 10) : 9e5)); news = news || n; }
    }
    if (news) this.mem.delete(k); return news;
  }
  private cover(pair: string, tf: Tf, a: number) { this.db.prepare('INSERT INTO cover VALUES (?, ?, ?) ON CONFLICT (pair, tf) DO UPDATE SET a = MIN(a, excluded.a)').run(pair, tf, a); }
  load = (pair: string, tf: Tf): Bars => {
    const k = pair + tf, m = this.mem.get(k); if (m) return m; const rows = this.db.prepare('SELECT t, o, h, l, c, v FROM candles WHERE pair = ? AND tf = ? ORDER BY t').all(pair, tf) as Record<string, number>[], b: Bars = { t: [], x: [], o: [], h: [], l: [], c: [], v: [] }, now = this.now();
    rows.forEach((r, i) => { b.t.push(r.t); b.o.push(r.o); b.h.push(r.h); b.l.push(r.l); b.c.push(r.c); b.v.push(r.v); b.x.push(Math.min(tf === 'M' ? monthEnd(r.t) : r.t + MS[tf], i + 1 < rows.length ? rows[i + 1].t : now)); }); if (this.mem.size > 1200) this.mem.clear(); this.mem.set(k, b); return b;
  };
}
