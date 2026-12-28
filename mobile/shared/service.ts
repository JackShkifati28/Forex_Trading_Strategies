// Everything the app can ask for. The server runs this on OANDA prices; the demo runs the same code in the browser on sample prices.
import { calc } from './indicators.ts';
import { MS, TFS, WARM, at, backtest, costOf, condText, describe, dp, explain, finder, mainTf, needs, rightNow, show, simulate, stats, type Backtest, type Find } from './engine.ts';
import type { Bars, Config, Load, Rules, Strategy, Tf, Trade, Version } from './types.ts';
import { DEFAULT_ALERTS, decide, fresh, preview, type AlertSettings, type AlertState, type Event, type Note } from './alerts.ts';
import { INDICATORS } from './indicators.ts';
import { seeds } from './seeds.ts';

export interface Store { get<T>(k: string): T | null; set(k: string, v: unknown): void; put(kind: string, id: string, e: number, v: unknown): void; one<T>(kind: string, id: string): T | null; list<T>(kind: string, limit?: number): T[]; del(kind: string, id: string): void; wipe(kind: string): void }
export interface Quote { pair: string; price: number; at: number }
export interface Prices { sample: boolean; pairs(): Promise<string[]>; ensure(pair: string, tfs: Tf[], from: number, to: number): Promise<boolean>; load: Load; quotes(): Promise<Quote[]>; spreads(pairs: string[]): Promise<Record<string, number>> }
export type Where = Strategy['send'];
export interface Deliver { (n: Note, where: Where): Promise<{ sent: number; error?: string }> }
export interface Signal { key: string; sid: number; v: number; name: string; t: Trade; pre: boolean; late: boolean; found: number; took?: boolean; note?: string }
export interface View { id: number; n: string; cols: number; w: { id: number; sid: number; pair: string; tf: Tf; ind: 'strategy' | 'chart' | 'none' }[] }
export interface HealthSettings { stop: boolean; after: number; where: Where; back: boolean }
export interface Health { ok: boolean; started: number; priceAt: number | null; checkAt: number | null; error: string | null; since: number | null; told: boolean; open: boolean; past: { from: number; to: number; why: string; late: number }[] }
export interface ChartInd { id: number; t: string; p: number[]; src: 'Close' | 'Open' | 'High' | 'Low'; c: number; w: number }
export class Oops extends Error {}

const DAY = 864e5, GAP: Record<Tf, number> = { M5: WARM * MS.M5 * 1.6 + 3 * DAY, M15: WARM * MS.M15 * 1.6 + 3 * DAY, H1: WARM * MS.H1 * 1.6 + 3 * DAY, H4: WARM * MS.H4 * 1.5, D: WARM * MS.D * 1.45, W: 260 * MS.W, M: 120 * MS.M };
export const warmFrom = (tf: Tf, from: number) => from - GAP[tf];
/** Forex trades from Sunday 17:00 to Friday 17:00 in New York. */
const ny = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
export function marketOpen(t: number) { const p = Object.fromEntries(ny.formatToParts(t).map((x) => [x.type, x.value])), h = Number(p.hour); return p.weekday === 'Sat' ? false : p.weekday === 'Sun' ? h >= 17 : p.weekday === 'Fri' ? h < 17 : true; }
const each = async <T,>(a: T[], n: number, f: (x: T) => Promise<void>) => { let i = 0; await Promise.all(Array.from({ length: Math.min(n, a.length) }, async () => { while (i < a.length) await f(a[i++]); })); };

export class Service {
  store: Store; prices: Prices; now: () => number; deliver: Deliver; config: Record<string, unknown>; private busy: Promise<unknown> = Promise.resolve(); private dirty = true;
  constructor(o: { store: Store; prices: Prices; now?: () => number; deliver?: Deliver; config?: Record<string, unknown> }) { this.store = o.store; this.prices = o.prices; this.now = o.now || Date.now; this.deliver = o.deliver || (async () => ({ sent: 0 })); this.config = o.config || {}; }

  // ---------- saved things ----------
  list(): Strategy[] { return this.store.get<Strategy[]>('strategies') || []; }
  private save(l: Strategy[]) { this.store.set('strategies', l); this.dirty = true; }
  alerts(): AlertSettings { return { ...DEFAULT_ALERTS, ...this.store.get<AlertSettings>('alerts') }; }
  hset(): HealthSettings { return { stop: true, after: 15, where: 'Phone', back: true, ...this.store.get<HealthSettings>('hset') }; }
  health(): Health { return this.store.get<Health>('health') || { ok: true, started: this.now(), priceAt: null, checkAt: null, error: null, since: null, told: false, open: marketOpen(this.now()), past: [] }; }
  signals(): Signal[] { return this.store.list<Signal>('signal', 2000); }
  /** First start: the bot's two strategies go live. `back` (days) replays recent history so sample data has something to show. */
  async setup({ back = 0 } = {}) {
    if (!this.store.get('strategies')) {
      const pairs = await this.prices.pairs(), from = this.now() - back * DAY, l = seeds(pairs, from); l.slice(0, 2).forEach((s) => { s.live = 1; s.log = [{ v: 1, from, to: null }]; }); this.save(l);
      if (back) { const d = this.deliver; this.deliver = async () => ({ sent: 0 }); await this.tick(); this.deliver = d; this.signals().forEach((s) => this.store.put('signal', s.key, s.t.at, { ...s, late: false, found: s.t.at })); this.store.set('alertState', {}); this.store.wipe('note'); }
    }
    if (!this.store.get('views')) { const p = await this.prices.pairs(), g = (x: string) => (p.includes(x) ? x : p[0]); this.store.set('views', [{ id: 1, n: 'Morning check', cols: 2, w: [{ id: 1, sid: 1, pair: g('EUR_USD'), tf: 'H4', ind: 'strategy' }, { id: 2, sid: 2, pair: g('GBP_USD'), tf: 'H4', ind: 'strategy' }, { id: 3, sid: 1, pair: g('USD_JPY'), tf: 'H4', ind: 'strategy' }, { id: 4, sid: 3, pair: g('AUD_USD'), tf: 'H4', ind: 'strategy' }] }] satisfies View[]); }
  }
  private strat(id: number) { const s = this.list().find((x) => x.id === id); if (!s) throw new Oops('That strategy was deleted.'); return s; }
  private ver(s: Strategy, v?: number | null) { return s.vers.find((x) => x.v === v) || s.vers[s.vers.length - 1]; }
  private find(): Find { return finder(this.list()); }
  private async ready(r: Rules, pairs: string[], from: number, to: number, tf?: Tf | null) { const tfs = needs(r, this.find(), tf); await each(pairs, 4, async (p) => { for (const t of tfs) await this.prices.ensure(p, [t], warmFrom(t, from), to); }); }
  check(r: Rules, pairs: string[]) {
    const bad = (m: string): never => { throw new Oops(m); }; if (!r.pairs?.length) bad('Pick at least one pair.'); if (r.pairs.some((p) => !pairs.includes(p))) bad('One of those pairs is not available.');
    if (r.parts) { if (r.parts.length < 2) bad('Pick at least two strategies to combine.'); const f = this.find(); r.parts.forEach((q) => { const p = f(q.id, q.v); if (!p) bad('One of the combined strategies was deleted.'); else if (p.ver.parts || p.ver.side === 'Alert only') bad('That strategy can\u2019t be part of a combination.'); }); return; }
    if (!r.conds.some((c) => !c.f)) bad('Add at least one trigger condition.');
    r.conds.forEach((c) => { if (!TFS.includes(c.tf)) bad('Pick a timeframe for every condition.'); if (c.b.t === 'num' && !Number.isFinite(Number(c.b.v ?? NaN))) bad('Fill in the number in every condition.'); [c.a, c.b].forEach((s) => { if (s.t !== 'num' && s.t !== 'close' && (!INDICATORS[s.t] || !INDICATORS[s.t].lines.some((l) => l[0] === (s.k || 'v')))) bad('A condition uses an unknown indicator.'); if (s.p?.some((x) => !Number.isFinite(x) || Math.abs(x) > 1e6)) bad('An indicator setting is not a number.'); }); });
    if (!(r.sl >= 0) || !(r.tp >= 0)) bad('Stop loss and take profit must be 0 or more.'); if (r.exit === 'Stop or target only' && !r.sl && !r.tp && r.side !== 'Alert only') bad('Set a stop loss or a take profit, or choose another way to end the signal.');
  }

  // ---------- live monitoring ----------
  /** One check: get new candles, look for signals, send alerts. Runs one at a time. */
  tick(): Promise<{ found: number }> { const r = this.busy.then(() => this.run()); this.busy = r.catch(() => {}); return r; }
  private async run() {
    const now = this.now(), h = this.health(), hs = this.hset(), open = marketOpen(now); let error: string | null = null, quotes: Quote[] = [];
    try { quotes = await this.prices.quotes(); if (open && quotes.length && !this.prices.sample) { const newest = Math.max(...quotes.map((q) => q.at)); if (now - newest > 10 * 6e4) error = 'OANDA is answering, but its prices have not moved for ' + Math.round((now - newest) / 6e4) + ' minutes'; } } catch (e) { error = (e as Error).message; }
    const found: Signal[] = [], ended: Signal[] = []; let late = 0;
    if (!error) { try { const l = this.list(), f = this.find(), dirty = this.dirty; this.dirty = false;
      for (const s of l.filter((x) => x.live)) { const g = s.log[s.log.length - 1], v = this.ver(s, s.live), tfs = needs(v, f), m = mainTf(v, f);
        await each(v.pairs, 4, async (p) => {
          let news = false; for (const t of tfs) news = (await this.prices.ensure(p, [t], warmFrom(t, g.from), now)) || news; if (!news && !dirty) return;
          const r = simulate(v, p, this.prices.load, f, { from: g.from, to: now });
          for (const t of [...r.trades, ...(r.open ? [r.open] : [])]) {
            const pre = t.at <= g.from; if (pre && (t.s === 0 || (t.out != null && t.out <= g.from))) continue; const key = [s.id, v.v, g.from, p, t.at].join('-'), old = this.store.one<Signal>('signal', key), isLate = now - t.at > Math.max(6e5, h.since ? 6e5 : MS[m] / 8);
            const sig: Signal = { ...(old || { key, sid: s.id, v: v.v, found: now, pre, late: !pre && isLate }), name: s.name, t } as Signal; if (JSON.stringify(old?.t) !== JSON.stringify(t) || !old) this.store.put('signal', key, t.at, sig);
            if (!old && !pre) { found.push(sig); if (sig.late) late++; } if (old && old.t.out == null && t.out != null) ended.push(sig);
          }
        });
        if (s.rep === 'Once' && found.some((x) => x.sid === s.id)) await this.setLive({ id: s.id, v: null });
      } } catch (e) { error = (e as Error).message; this.dirty = true; } }
    await this.watch(h, hs, error, open, now, late, quotes); await this.send(found, ended, now); return { found: found.length };
  }
  private async watch(h: Health, hs: HealthSettings, error: string | null, open: boolean, now: number, late: number, quotes: Quote[]) {
    h.open = open; h.checkAt = now; if (quotes.length) this.store.set('quotes', quotes);
    if (error) { h.ok = false; h.error = error; h.since = h.since || h.priceAt || now; if (hs.stop && !h.told && now - h.since >= hs.after * 6e4) { h.told = true; await this.push({ title: 'Prices stopped', body: error + '. Signals are on hold.', at: now, keys: [] }, hs.where); } }
    else { if (h.since) { h.past = [{ from: h.since, to: now, why: h.error || '', late }, ...h.past].slice(0, 20); if (h.told && hs.back) await this.push({ title: 'Monitoring is working again', body: late ? late + (late === 1 ? ' signal was' : ' signals were') + ' found late.' : 'No signals were missed.', at: now, keys: [] }, hs.where); } h.ok = true; h.error = null; h.since = null; h.told = false; h.priceAt = now; }
    this.store.set('health', h);
  }
  private ev(s: Signal, end?: string): Event { return { key: s.key, pair: s.t.pair, s: s.t.s, name: s.name, at: s.t.at, price: s.t.en.toFixed(dp(s.t.pair)), end }; }
  private async send(found: Signal[], ended: Signal[], now: number) {
    const set = this.alerts(), l = this.list(), st = this.store.get<Record<string, AlertState>>('alertState') || {}, daily = this.store.get<Record<string, string>>('daily') || {}, day = new Date(now).toISOString().slice(0, 10);
    const where = new Set<Where>([...Object.keys(st) as Where[], ...l.map((s) => s.send)]);
    for (const w of where) { if (w === 'Nowhere') continue; const mine = (s: Signal) => l.find((x) => x.id === s.sid)?.send === w, evs = found.filter(mine).filter((s) => { const x = l.find((q) => q.id === s.sid)!; if (x.rep !== 'At most once a day') return true; if (daily[x.id] === day) return false; daily[x.id] = day; return true; }).map((s) => this.ev(s)); if (set.ends) evs.push(...ended.filter(mine).filter((s) => !s.pre).map((s) => this.ev(s, s.t.pips.toFixed(0) + ' pips, ' + s.t.why)));
      st[w] = st[w] || fresh(); for (const n of decide(evs, set, st[w], now)) await this.push(n, w); }
    this.store.set('alertState', st); this.store.set('daily', daily);
  }
  private async push(n: Note, w: Where) { let r: { sent: number; error?: string }; try { r = await this.deliver(n, w); } catch (e) { r = { sent: 0, error: (e as Error).message }; } this.store.put('note', n.at + '-' + Math.random().toString(36).slice(2, 8), n.at, { ...n, where: w, ...r }); return r; }

  // ---------- what the app calls ----------
  async state() { const pairs = await this.prices.pairs(), f = this.find(), runs = this.runs(); return { sample: this.prices.sample, now: this.now(), config: this.config, pairs, health: this.health(), hset: this.hset(), alerts: this.alerts(), views: this.store.get<View[]>('views') || [], inds: this.store.get<ChartInd[]>('inds') || [{ id: 1, t: 'BB', p: [30, 2], src: 'Close', c: 0, w: 1.8 }, { id: 2, t: 'EMA', p: [20], src: 'Close', c: 1, w: 1.8 }, { id: 3, t: 'STOCH', p: [7, 10, 3], src: 'Close', c: 0, w: 1.8 }], strategies: this.list().map((s) => ({ ...s, text: Object.fromEntries(s.vers.map((v) => [v.v, describe(v, f)])), tf: mainTf(this.ver(s, s.live), f), runs: runs.filter((r) => r.sid === s.id).length })) }; }
  private card(s: Signal) { const t = s.t, b = this.prices.load(t.pair, t.tf), i = at(b, t.at), z = Math.min(b.c.length, i + 14), a = Math.max(0, z - 54), cut = (x: (number | null)[]) => x.slice(a, z), specs = [...new Map(t.hit.steps.filter((q) => q.c.tf === t.tf).flatMap((q) => [q.c.a, q.c.b]).filter((q) => q.t !== 'num' && q.t !== 'close' && INDICATORS[q.t].on === 'price').map((q) => [q.t + q.p, q])).values()]; return { ...s, t: { ...t, hit: { ...t.hit, steps: [] } }, n: t.hit.steps.length, mini: { o: cut(b.o), h: cut(b.h), l: cut(b.l), c: cut(b.c), dot: i - a, lines: specs.flatMap((q) => { const r = calc(b, q.t, q.p, q.src); return INDICATORS[q.t].lines.map((l) => ({ k: l[0], t: q.t, v: cut(r[l[0]]) })); }) } }; }
  private async have(sigs: Signal[]) { const from = new Map<string, number>(); sigs.forEach((s) => { const k = s.t.pair + '|' + s.t.tf; from.set(k, Math.min(from.get(k) ?? Infinity, s.t.at)); }); await each([...from], 4, async ([k, t]) => { const [p, tf] = k.split('|') as [string, Tf]; await this.prices.ensure(p, [tf], warmFrom(tf, t), this.now()); }); }
  async live({ state = 'All', sid = 0, limit = 20 }: { state?: string; sid?: number; limit?: number }) {
    const all = this.signals(), on = (s: Signal) => s.t.out == null, pick = all.filter((s) => (!sid || s.sid === sid) && (state === 'All' || (state === 'Active') === on(s))).sort((a, b) => Number(on(b)) - Number(on(a)) || b.t.at - a.t.at); const page = pick.slice(0, limit); await this.have(page);
    const strategies = this.list().filter((s) => s.live).map((s) => { const g = s.log[s.log.length - 1], m = all.filter((x) => x.sid === s.id && x.v === s.live && !x.pre && x.t.at > g.from), d = m.filter((x) => x.t.out != null && x.t.s), w = d.filter((x) => x.t.pips > 0).length; return { id: s.id, n: s.name, v: s.live, from: g.from, active: all.filter((x) => x.sid === s.id && x.v === s.live && on(x)).length, ended: d.length, won: w, net: d.reduce((a, x) => a + x.t.pips, 0) }; });
    return { total: pick.length, strategies, signals: page.map((s) => this.card(s)) };
  }
  async signal({ key }: { key: string }) {
    const s = this.store.one<Signal>('signal', key); if (!s) throw new Oops('That signal is no longer saved.'); const x = await this.why(s.t, s.t.at, s.t.out); const past = this.signals().filter((q) => q.sid === s.sid && q.v === s.v && !q.pre && q.t.out != null && q.t.s === s.t.s && q.t.s).sort((a, b) => a.t.at - b.t.at);
    return { ...x, signal: { ...s, t: { ...s.t, hit: { ...s.t.hit, steps: [] } } }, record: { n: past.length, won: past.filter((q) => q.t.pips > 0).length, last: past.slice(-12).map((q) => q.t.pips) } };
  }
  private async why(t: { pair: string; tf: Tf; hit?: Trade['hit']; steps?: Trade['hit']['steps'] }, e: number, out: number | null) { const steps = t.hit ? t.hit.steps : t.steps!; const first = Math.min(e, ...steps.map((s) => s.e)); for (const tf of new Set([t.tf, ...steps.map((s) => s.c.tf)])) await this.prices.ensure(t.pair, [tf], warmFrom(tf, first), this.now()); return { pair: t.pair, tf: t.tf, ...explain(t.pair, t.tf, steps, e, out, this.prices.load) }; }
  async journal({ key, took, note }: { key: string; took?: boolean; note?: string }) { const s = this.store.one<Signal>('signal', key); if (!s) throw new Oops('That signal is no longer saved.'); if (took !== undefined) s.took = took; if (note !== undefined) s.note = String(note).slice(0, 2000); this.store.put('signal', key, s.t.at, s); return { ok: true }; }
  async journalList({ show: w = 'All' }: { show?: string }) { const all = this.signals().filter((s) => s.t.s).sort((a, b) => b.t.at - a.t.at), sum = (took: boolean) => { const d = all.filter((s) => s.took === took && s.t.out != null); return { n: d.length, won: d.filter((s) => s.t.pips > 0).length, net: d.reduce((a, s) => a + s.t.pips, 0) }; }; return { taken: sum(true), skipped: sum(false), rows: all.filter((s) => w === 'All' || (w === 'Taken' && s.took === true) || (w === 'Skipped' && s.took === false) || (w === 'Not marked' && s.took === undefined)).slice(0, 100).map((s) => ({ key: s.key, pair: s.t.pair, s: s.t.s, name: s.name, at: s.t.at, out: s.t.out, pips: s.t.pips, took: s.took, note: s.note })) }; }
  async markets() { const now = this.now(), pairs = await this.prices.pairs(), q = new Map((this.store.get<Quote[]>('quotes') || []).map((x) => [x.pair, x.price])); await each(pairs, 6, async (p) => { await this.prices.ensure(p, ['H1'], now - 6 * DAY, now); }); return pairs.map((pair) => { const b = this.prices.load(pair, 'H1'), c = b.c, z = c.length - 1, price = q.get(pair) ?? c[z], i = Math.max(0, z - 24); return { pair, price, change: c[i] ? 100 * (price / c[i] - 1) : 0, spark: c.slice(-48) }; }); }
  async candles({ pair, tf, count = 300, before }: { pair: string; tf: Tf; count?: number; before?: number }) { if (!TFS.includes(tf) || !(await this.prices.pairs()).includes(pair)) throw new Oops('That chart is not available.'); const to = before || this.now(); count = Math.min(1500, Math.max(50, count)); const from = to - MS[tf] * (count + 260) * (TFS.indexOf(tf) < 4 ? 1.6 : TFS.indexOf(tf) === 4 ? 1.45 : 1) - 3 * DAY; await this.prices.ensure(pair, [tf], from, this.now()); const b = this.prices.load(pair, tf), z = before ? at(b, before) + 1 : b.c.length, a = Math.max(0, z - count - 260); const cut = (x: number[]) => x.slice(a, z), q = (this.store.get<Quote[]>('quotes') || []).find((x) => x.pair === pair); return { pair, tf, bars: { t: cut(b.t), x: cut(b.x), o: cut(b.o), h: cut(b.h), l: cut(b.l), c: cut(b.c), v: cut(b.v) } as Bars, price: q?.price ?? b.c[b.c.length - 1], more: a > 0 }; }

  async saveStrategy(o: { id?: number | null; base?: number; name: string; rep: Strategy['rep']; send: Strategy['send']; rules: Rules; live?: boolean }) {
    this.check(o.rules, await this.prices.pairs()); const l = this.list(), old = o.id ? l.find((s) => s.id === o.id) : null, strip = (r: Rules) => { const { v, made, ...x } = r as Version; return JSON.stringify(x, Object.keys(x).sort().concat(['a', 'b', 't', 'p', 'k', 'src', 'v', 'op', 'tf', 'f', 'id', 'conds', 'parts'])); }; const { v: _v, made: _m, ...rules } = o.rules as Version, name = (o.name || '').trim().slice(0, 60) || 'Untitled strategy';
    if (rules.parts?.some((q) => q.id === o.id)) throw new Oops('A strategy can\u2019t be combined with itself.');
    let id: number, v: number, same = false;
    if (old) { id = old.id; const b = old.vers.find((x) => x.v === o.base); same = !!b && strip(b) === strip(rules); v = same ? b!.v : Math.max(...old.vers.map((x) => x.v)) + 1; if (!same) old.vers.push({ ...rules, v, made: this.now() }); Object.assign(old, { name, rep: o.rep, send: o.send }); }
    else { id = Math.max(0, ...l.map((s) => s.id), this.store.get<number>('lastId') || 0) + 1; this.store.set('lastId', id); v = 1; l.push({ id, name, rep: o.rep, send: o.send, vers: [{ ...rules, v, made: this.now() }], live: null, log: [] }); }
    this.save(l); if (o.live) await this.setLive({ id, v }); return { id, v, same };
  }
  /** Going live never needs a backtest. Switching versions closes the old version's record and starts a new one. */
  async setLive({ id, v }: { id: number; v: number | null }) {
    const now = this.now(), l = this.list(), s = l.find((x) => x.id === id); if (!s) throw new Oops('That strategy was deleted.'); if (v && !s.vers.some((x) => x.v === v)) throw new Oops('That version does not exist.'); if (s.live === v) return { ok: true };
    if (v) this.check(this.ver(s, v), await this.prices.pairs());
    s.log.forEach((g) => { if (g.to == null) g.to = now; }); this.signals().filter((x) => x.sid === id && x.t.out == null).forEach((x) => { this.store.put('signal', x.key, x.t.at, { ...x, t: { ...x.t, out: now, x: null, why: v ? 'another version went live' : 'monitoring was paused' } }); }); s.live = v; if (v) s.log.push({ v, from: now, to: null }); this.save(l); return { ok: true };
  }
  async deleteStrategy({ id }: { id: number }) { const l = this.list(), used = l.find((s) => s.id !== id && s.vers.some((v) => v.parts?.some((q) => q.id === id))); if (used) throw new Oops('\u201c' + used.name + '\u201d is built from this strategy. Delete that one first.'); await this.setLive({ id, v: null }).catch(() => {}); this.save(this.list().filter((s) => s.id !== id)); this.store.set('views', (this.store.get<View[]>('views') || []).map((w) => ({ ...w, w: w.w.filter((q) => q.sid !== id) }))); return { ok: true }; }
  async preview({ rules }: { rules: Rules }) { this.check(rules, await this.prices.pairs()); const now = this.now(), from = now - 182 * DAY, f = this.find(), pairs = rules.pairs.slice(0, 12); await this.ready(rules, pairs, from, now); let n = 0, last = 0; pairs.forEach((p) => simulate(rules, p, this.prices.load, f, { from, to: now }).trades.concat().forEach((t) => { if (t.at > from) { n++; last = Math.max(last, t.at); } })); return { n, last, pairs: pairs.length, of: rules.pairs.length }; }
  async status({ id, pair }: { id: number; pair: string }) {
    const s = this.strat(id), v = this.ver(s, s.live), now = this.now(), f = this.find(); await this.ready(v, [pair], now, now); const r = rightNow(v, pair, this.prices.load, f, now), act = this.signals().find((x) => x.sid === id && x.t.pair === pair && x.t.out == null), g = s.log[s.log.length - 1]; const all = this.signals().filter((x) => x.sid === id && !x.pre && x.t.s && x.t.out != null);
    const versions = s.vers.map((q) => { const m = all.filter((x) => x.v === q.v); return { v: q.v, n: m.length, won: m.filter((x) => x.t.pips > 0).length, net: m.reduce((a, x) => a + x.t.pips, 0) }; });
    return { s: r.s, rows: r.rows.map((x) => ({ t: x.part || (x.c!.f ? 'Filter: ' : '') + condText(x.c!), ok: x.ok, e: x.e, text: x.text, side: x.side })), active: act ? { s: act.t.s, at: act.t.at, pips: act.t.pips, key: act.key } : null, versions, live: s.live && g ? { v: s.live, from: g.from } : null };
  }
  /** Live results next to a backtest of the 12 months before the version went live. */
  async compare({ id }: { id: number }) {
    const s = this.strat(id), g = s.log[s.log.length - 1]; if (!s.live || !g) return null; const v = this.ver(s, s.live); if (v.side === 'Alert only') return null; const from = g.from - 365 * DAY, pairs = v.pairs; await this.ready(v, pairs, from, g.from); const spreads = await this.prices.spreads(pairs), cost = { spread: null, spreads, slip: .5 };
    const b = backtest(id, s.name, v, { pairs, tf: null, from, to: g.from, ...cost, unseen: 0, side: 'Buy' }, this.prices.load, this.find()).st, l = this.signals().filter((x) => x.sid === id && x.v === s.live && !x.pre && x.t.at > g.from && x.t.out != null).sort((a, c) => a.t.out! - c.t.out!), { curve: _, ...L } = stats(l.map((x) => ({ pips: x.t.pips - costOf(cost, x.t.pair) })), (this.now() - g.from) / (30.44 * DAY)), se = 2 * Math.sqrt(b.win * (1 - b.win) / Math.max(1, L.n));
    return { back: b, live: L, verdict: L.n < 10 || b.n < 10 ? 'early' : L.win < b.win - se ? 'worse' : L.win > b.win + se ? 'better' : 'inline' };
  }

  async backtest({ picks, cfg }: { picks: { id: number; v: number }[]; cfg: Config }) {
    if (!picks?.length || picks.length > 3) throw new Oops('Pick one to three strategies.'); const now = this.now(); cfg = { ...cfg, to: Math.min(cfg.to, now), spread: cfg.spread == null ? null : Math.max(0, +cfg.spread || 0), spreads: undefined, slip: Math.max(0, +cfg.slip || 0), unseen: Math.min(50, Math.max(0, +cfg.unseen || 0)) }; if (!(cfg.from < cfg.to - DAY)) throw new Oops('The end date must be after the start date.');
    const ids: string[] = []; for (const p of picks) { const s = this.strat(p.id), v = this.ver(s, p.v), pairs = cfg.pairs?.length ? cfg.pairs : v.pairs, tf = cfg.tf || mainTf(v, this.find()), bars = pairs.length * (cfg.to - cfg.from) / MS[tf]; if (bars > 6e5) throw new Oops('That is too many candles for one run. Choose shorter dates, fewer pairs or a larger timeframe.'); await this.ready(v, pairs, cfg.from, cfg.to, cfg.tf); const r = backtest(p.id, s.name, v, { ...cfg, pairs: cfg.pairs?.length ? cfg.pairs : null, ...(cfg.spread == null ? { spreads: await this.prices.spreads(pairs) } : {}) }, this.prices.load, this.find()), id = now.toString(36) + Math.random().toString(36).slice(2, 6); this.store.put('run', id, now + ids.length, { ...r, id, made: now, text: describe(v, this.find()) }); ids.push(id); }
    return { ids };
  }
  runs() { return this.store.list<Backtest & { id: string; made: number }>('run', 60).map(({ trades: _t, misses: _m, checks: _c, curve: _v, ...r }) => r); }
  async runList() { return this.runs(); }
  async result({ id }: { id: string }) { const r = this.store.one<Backtest & { id: string; made: number; text: string }>('run', id); if (!r) throw new Oops('That run was deleted.'); const thin = Math.max(1, Math.ceil(r.curve.length / 400)); const by = r.pairs.map((pair) => { const m = r.trades.filter((t) => t.pair === pair); return { pair, n: m.length, won: m.filter((t) => t.pips > 0).length, net: m.reduce((a, t) => a + t.pips, 0), cost: costOf(r.cfg, pair) }; }).filter((x) => x.n).sort((a, b) => b.net - a.net); return { ...r, by, curve: r.curve.filter((_, i) => i % thin === 0 || i === r.curve.length - 1), trades: r.trades.map((t, i) => ({ i, pair: t.pair, tf: t.tf, s: t.s, at: t.at, en: t.en, out: t.out, x: t.x, pips: t.pips, why: t.why })), misses: r.misses.map((m, i) => ({ i, pair: m.pair, s: m.s, e: m.e, why: condText(m.steps.find((q) => !q.ok)!.c) })), checks: r.checks.map((c) => ({ ...c, t: c.t ? (c.t.f ? 'Filter: ' : '') + condText(c.t) : c.name })) }; }
  async explainRun({ id, trade, miss }: { id: string; trade?: number; miss?: number }) { const r = this.store.one<Backtest>('run', id); if (!r) throw new Oops('That run was deleted.'); const t = trade != null ? r.trades[trade] : null, m = miss != null ? r.misses[miss] : null; if (!t && !m) throw new Oops('That trade is not in this run.'); const x = await this.why((t || m)!, t ? t.at : m!.e, t ? t.out : null), same = t ? r.trades.filter((q) => q.s === t.s) : []; return { ...x, name: r.name, v: r.v, sid: r.sid, trade: t ? { ...t, hit: undefined } : null, miss: m ? { s: m.s, e: m.e } : null, record: { n: same.length, won: same.filter((q) => q.pips > 0).length, last: same.slice(-12).map((q) => q.pips) } }; }
  async deleteRun({ id }: { id: string }) { this.store.del('run', id); return { ok: true }; }

  async windows({ id }: { id: number }) {
    const V = (this.store.get<View[]>('views') || []).find((x) => x.id === id), f = this.find(), now = this.now(), l = this.list(), inds = (await this.state()).inds; if (!V) return [];
    const out: unknown[] = []; for (const w of V.w) { const s = l.find((x) => x.id === w.sid); if (!s) continue; const v = this.ver(s, s.live); await this.ready(v, [w.pair], now - 40 * DAY, now); await this.prices.ensure(w.pair, [w.tf], warmFrom(w.tf, now), now); const b = this.prices.load(w.pair, w.tf), z = b.c.length, a = Math.max(0, z - 64), cut = (x: (number | null)[]) => x.slice(a, z); const r = rightNow(v, w.pair, this.prices.load, f, now), sim = v.side === 'Alert only' ? null : simulate(v, w.pair, this.prices.load, f, { from: now - 40 * DAY, to: now }).open;
      const specs = w.ind === 'none' ? [] : w.ind === 'chart' ? inds.map((q) => ({ t: q.t, p: q.p, src: q.src })) : (v.parts ? v.parts.flatMap((q) => f(q.id, q.v)?.ver.conds || []) : v.conds).flatMap((c) => [c.a, c.b]).filter((q) => q.t !== 'num' && q.t !== 'close'); const uniq = [...new Map(specs.filter((q) => INDICATORS[q.t].on === 'price').map((q) => [q.t + q.p, q])).values()];
      out.push({ id: w.id, sid: w.sid, n: s.name, pair: w.pair, tf: w.tf, ind: w.ind, met: r.rows.filter((x) => x.ok).length, of: r.rows.length, active: sim ? { s: sim.s, pips: sim.pips } : null, mini: { o: cut(b.o), h: cut(b.h), l: cut(b.l), c: cut(b.c), dot: null, lines: uniq.flatMap((q) => { const y = calc(b, q.t, q.p, q.src); return INDICATORS[q.t].lines.map((k) => ({ k: k[0], t: q.t, v: cut(y[k[0]]) })); }) } }); }
    return out;
  }
  async saveViews({ views }: { views: View[] }) { if (!Array.isArray(views) || !views.length || views.length > 30) throw new Oops('Keep at least one view.'); this.store.set('views', views); return { ok: true }; }
  async saveInds({ inds }: { inds: ChartInd[] }) { if (!Array.isArray(inds) || inds.length > 20 || inds.some((x) => !INDICATORS[x.t])) throw new Oops('Those indicators could not be saved.'); this.store.set('inds', inds); return { ok: true }; }
  async saveAlerts(s: Partial<AlertSettings>) { if (s.tz) try { new Intl.DateTimeFormat('en', { timeZone: s.tz }); } catch { throw new Oops('Unknown time zone.'); } this.store.set('alerts', { ...this.alerts(), ...s }); return { ok: true }; }
  async saveHealth(s: Partial<HealthSettings>) { this.store.set('hset', { ...this.hset(), ...s }); return { ok: true }; }
  /** What the current alert settings would have done with the last 30 days, replayed on the live strategies. */
  async alertPreview() { const now = this.now(), from = now - 30 * DAY, f = this.find(), ev: Event[] = []; for (const s of this.list().filter((x) => x.live && x.send !== 'Nowhere')) { const v = this.ver(s, s.live); await this.ready(v, v.pairs, from, now); v.pairs.forEach((p) => { const r = simulate(v, p, this.prices.load, f, { from, to: now }); [...r.trades, ...(r.open ? [r.open] : [])].filter((t) => t.at > from).forEach((t) => ev.push({ key: [s.id, p, t.at].join('-'), pair: p, s: t.s, name: s.name, at: t.at, price: t.en.toFixed(dp(p)) })); }); } const r = preview(ev.sort((a, b) => a.at - b.at), this.alerts(), now); return { signals: r.signals, silent: r.silent, waiting: r.waiting, count: r.notes.length, notes: r.notes.slice(0, 5) }; }
  async notes() { return this.store.list<Note & { where: string; sent: number; error?: string }>('note', 30); }
  async test({ where = 'Phone' }: { where?: Where }) { return this.push({ title: 'Test alert', body: 'Alerts from ' + show('EUR_USD') + ' and your other pairs will look like this.', at: this.now(), keys: [] }, where); }
}
export const METHODS = ['state', 'live', 'signal', 'journal', 'journalList', 'markets', 'candles', 'saveStrategy', 'setLive', 'deleteStrategy', 'preview', 'status', 'compare', 'backtest', 'runList', 'result', 'explainRun', 'deleteRun', 'windows', 'saveViews', 'saveInds', 'saveAlerts', 'saveHealth', 'alertPreview', 'notes', 'test'] as const;
export type Method = (typeof METHODS)[number];

export class MemoryStore implements Store {
  kv = new Map<string, string>(); rows = new Map<string, Map<string, { e: number; v: string }>>();
  get<T>(k: string) { const v = this.kv.get(k); return v == null ? null : (JSON.parse(v) as T); } set(k: string, v: unknown) { this.kv.set(k, JSON.stringify(v)); }
  put(kind: string, id: string, e: number, v: unknown) { if (!this.rows.has(kind)) this.rows.set(kind, new Map()); this.rows.get(kind)!.set(id, { e, v: JSON.stringify(v) }); }
  one<T>(kind: string, id: string) { const r = this.rows.get(kind)?.get(id); return r ? (JSON.parse(r.v) as T) : null; }
  list<T>(kind: string, limit = 200) { return [...(this.rows.get(kind)?.values() || [])].sort((a, b) => b.e - a.e).slice(0, limit).map((r) => JSON.parse(r.v) as T); }
  del(kind: string, id: string) { this.rows.get(kind)?.delete(id); } wipe(kind: string) { this.rows.delete(kind); }
}
