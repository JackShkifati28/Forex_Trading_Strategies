// The one strategy engine. Live monitoring and backtests both call simulate(), so they can't disagree.
import { INDICATORS, calc, type Series } from './indicators.ts';
import type { Bars, Cond, Config, Hit, Load, Miss, Rules, Spec, Stats, Step, Strategy, Tf, Trade, Version } from './types.ts';

export const TFS: Tf[] = ['M5', 'M15', 'H1', 'H4', 'D', 'W', 'M'];
export const TFN: Record<Tf, string> = { M5: '5 minute', M15: '15 minute', H1: '1 hour', H4: '4 hour', D: 'daily', W: 'weekly', M: 'monthly' };
export const MS: Record<Tf, number> = { M5: 3e5, M15: 9e5, H1: 36e5, H4: 144e5, D: 864e5, W: 6048e5, M: 31 * 864e5 };
export const WARM = 500; // candles before the start, the same window the Telegram bot replays
export const pip = (pair: string) => (/JPY|HUF|THB|INR/.test(pair.slice(4)) ? .01 : .0001);
export const dp = (pair: string) => (pip(pair) === .01 ? 3 : 5);
export const show = (pair: string) => pair.replace('_', '/');
export const isPrice = (s: Spec) => s.t === 'close' || (s.t !== 'num' && INDICATORS[s.t]?.on === 'price');

/** Position of the last candle closed at or before `e`. */
export function at(b: Bars, e: number): number { let a = 0, z = b.x.length; while (a < z) { const m = (a + z) >> 1; if (b.x[m] <= e) a = m + 1; else z = m; } return a - 1; }

// The SELL side of a "Both ways" strategy is its BUY side turned over.
const FLIP: Record<string, string> = { u: 'l', l: 'u' }, ZERO: Record<string, (v: number) => number> = { STOCH: (v) => 100 - v, RSI: (v) => 100 - v, SRSI: (v) => 100 - v, MFI: (v) => 100 - v, CRSI: (v) => 100 - v, UO: (v) => 100 - v, RVI: (v) => 100 - v, WILLR: (v) => -100 - v, PCTB: (v) => 1 - v };
const PAIRED: Record<string, Record<string, string>> = { DMI: { a: 'b', b: 'a' }, AROON: { a: 'b', b: 'a' }, VTX: { a: 'b', b: 'a' }, CKS: { a: 'b', b: 'a' }, PIV: { a: 'b', b: 'a', c: 'd', d: 'c' } };
export function mirror(c: Cond): Cond {
  const line = (s: Spec): Spec => (PAIRED[s.t]?.[s.k || ''] ? { ...s, k: PAIRED[s.t][s.k as string] } : s.k && FLIP[s.k] ? { ...s, k: FLIP[s.k] } : s.t === 'SRC' ? s : s);
  const ops = { 'crosses above': 'crosses below', 'crosses below': 'crosses above', 'is above': 'is below', 'is below': 'is above', crosses: 'crosses', touches: 'touches' } as const;
  // Lines that come in pairs (+DI and -DI) already swap, so the comparison keeps its direction.
  const swapped = PAIRED[c.a.t] && c.a.t !== 'CKS' && c.a.t !== 'PIV' && c.b.t === c.a.t;
  let b = line(c.b); if (c.b.t === 'num' && c.a.t !== 'close' && !PAIRED[c.a.t]) b = { ...c.b, v: (ZERO[c.a.t] || ((v: number) => -v))(c.b.v || 0) };
  if (PAIRED[c.a.t] && c.b.t === 'num') return { ...c, a: line(c.a) };
  return { ...c, a: line(c.a), b, op: swapped ? c.op : ops[c.op] };
}

export interface Compiled { c: Cond; b: Bars; A: Series; B: Series | null; n: number; ok: (e: number) => boolean }
export function compile(c: Cond, pair: string, load: Load): Compiled {
  const b = load(pair, c.tf), get = (s: Spec): Series | null => (s.t === 'num' ? null : s.t === 'close' ? b.c : calc(b, s.t, s.p, s.src)[s.k || 'v']);
  const A = get(c.a) as Series, B = get(c.b), n = Number(c.b.v), px = c.a.t === 'close';
  if (!A || (c.b.t !== 'num' && !B)) throw new Error('A condition uses an unknown indicator line');
  const ok = (e: number) => {
    const i = at(b, e); if (i < 1) return false;
    const a = A[i], a0 = A[i - 1], x = B ? B[i] : n, x0 = B ? B[i - 1] : n; if (a == null || x == null || Number.isNaN(x)) return false;
    if (c.op === 'is above') return a > x; if (c.op === 'is below') return a < x;
    if (c.op === 'touches' && px) return c.b.k === 'l' ? b.l[i] <= x : c.b.k === 'u' ? b.h[i] >= x : b.l[i] <= x && b.h[i] >= x;
    if (a0 == null || x0 == null) return false;
    const up = a0 <= x0 && a > x, dn = a0 >= x0 && a < x; return c.op === 'crosses above' ? up : c.op === 'crosses below' ? dn : up || dn;
  };
  return { c, b, A, B, n, ok };
}

export type Find = (id: number, v: number) => { name: string; ver: Version } | null;
export const finder = (list: Strategy[]): Find => (id, v) => { const s = list.find((x) => x.id === id), ver = s?.vers.find((x) => x.v === v); return s && ver ? { name: s.name, ver } : null; };
export function mainTf(r: Rules, find: Find): Tf {
  if (r.parts) return r.parts.map((q) => find(q.id, q.v)).filter((x) => !!x).map((x) => mainTf(x!.ver, find)).sort((a, b) => TFS.indexOf(a) - TFS.indexOf(b))[0] || 'H4';
  const s = r.conds.filter((c) => !c.f); return (s.length ? s : r.conds).map((c) => c.tf).sort((a, b) => TFS.indexOf(a) - TFS.indexOf(b))[0] || 'H4';
}
/** Every timeframe a strategy reads, so prices can be fetched before it runs. */
export function needs(r: Rules, find: Find, tf?: Tf | null): Tf[] {
  const m = mainTf(r, find), all = r.parts ? r.parts.flatMap((q) => { const p = find(q.id, q.v); return p ? needs(p.ver, find, tf) : []; }) : r.conds.map((c) => (c.tf === m && !c.f && tf ? tf : c.tf)); return [...new Set([...all, tf || m])];
}

interface SideState { s: 1 | -1 | 0; st: Compiled[]; fl: Compiled[]; k: number; seen: number[]; prev: boolean; near: boolean }
interface Fire { s: 1 | -1 | 0; steps: Step[] }
/** Walks candles in order and says which side's trigger conditions complete on each one. */
function triggers(r: Rules, pair: string, load: Load, find: Find, tfo?: Tf | null) {
  const m = mainTf(r, find), tf = tfo || m, conds = r.conds.map((c) => (c.tf === m && !c.f ? { ...c, tf } : c)), both = r.side === 'Both ways';
  const sides = (both ? [1, -1] : r.side === 'Sell' ? [-1] : r.side === 'Buy' ? [1] : [0]) as (1 | -1 | 0)[];
  const Q: SideState[] = sides.map((s) => { const C = conds.map((c) => compile(both && s < 0 ? mirror(c) : c, pair, load)); return { s, st: C.filter((x) => !x.c.f), fl: C.filter((x) => x.c.f), k: 0, seen: [], prev: false, near: false }; });
  const next = (e: number): { fires: Fire[]; near: Fire[] } => {
    const fires: Fire[] = [], near: Fire[] = []; if (!Q[0].st.length) return { fires, near };
    if (r.join === 'order') {
      const f0 = Q.map((q) => q.st[0].ok(e));
      if (both && f0[0] && f0[1]) { Q.forEach((q) => { q.k = 0; }); return { fires, near }; } // touched both sides: ambiguous
      if (both) f0.forEach((x, i) => { if (x) Q[1 - i].k = 0; });
      Q.forEach((q, i) => { if (q.k > 0 && f0[i]) { q.k = 1; q.seen[0] = e; } while (q.k < q.st.length && q.st[q.k].ok(e)) q.seen[q.k++] = e; if (q.k === q.st.length) { fires.push({ s: q.s, steps: q.st.map((x, j) => ({ c: x.c, e: q.seen[j], ok: true })) }); q.k = 0; } });
    } else {
      Q.forEach((q) => {
        const ok = q.st.map((x) => x.ok(e)), n = ok.filter(Boolean).length, on = r.join === 'any' ? n > 0 : n === ok.length;
        if (on && !q.prev) fires.push({ s: q.s, steps: q.st.map((x, i) => ({ c: x.c, e, ok: ok[i] })).filter((x) => r.join !== 'any' || x.ok) }); q.prev = on;
        const nr = r.join === 'all' && ok.length > 1 && n === ok.length - 1; if (nr && !q.near) near.push({ s: q.s, steps: q.st.map((x, i) => ({ c: x.c, e, ok: ok[i] })) }); q.near = nr;
      });
      if (both && Q[0].prev && Q[1].prev) { Q.forEach((q) => { q.prev = false; }); return { fires: [], near }; }
    }
    return { fires, near };
  };
  const filters = (s: number, e: number): Step[] => (Q.find((q) => q.s === s) || Q[0]).fl.map((x) => ({ c: x.c, e, ok: x.ok(e) }));
  return { tf, Q, next, filters };
}

export interface Sim { tf: Tf; trades: Trade[]; open: Trade | null; misses: Miss[]; hits: Hit[]; ends: number[] } // ends: when a one-way strategy's conditions appear upside down
export interface SimOpts { from: number; to: number; cost?: number; tf?: Tf | null; alertSide?: 1 | -1; ends?: boolean }
/** Runs one strategy version on one pair from warm-up to `to`. Trades that start before `from` are included; callers decide what to count. */
export function simulate(r: Rules, pair: string, load: Load, find: Find, o: SimOpts): Sim {
  const m = o.tf || mainTf(r, find), b = load(pair, m), start = Math.max(1, at(b, o.from) - WARM), end = at(b, o.to), P = pip(pair), cost = o.cost || 0;
  const trades: Trade[] = [], misses: Miss[] = [], hits: Hit[] = []; let pos: Trade | null = null, setup: Hit | null = null;
  // Combined strategies take the triggers of their parts.
  const ends: number[] = [], flips = new Set<number>(), wantEnds = o.ends || r.exit === 'Opposite signal'; let merged: Map<number, Hit[]> | null = null;
  if (r.parts) {
    merged = new Map(); const all: (Hit & { k: number })[] = [], last: Record<string, Hit | null> = {}, span = (r.within || 24) * 36e5;
    r.parts.forEach((q, k) => { const p = find(q.id, q.v); if (!p || p.ver.parts) return; const z = simulate(p.ver, pair, load, find, { ...o, cost: 0, ends: wantEnds }); z.ends.forEach((e) => { const i = at(b, e); if (i >= 0) flips.add(b.x[i] < e ? i + 1 : i); }); z.hits.forEach((h) => all.push({ ...h, k, steps: h.steps.map((s) => ({ ...s, part: p.name })) })); });
    all.sort((x, y) => x.e - y.e || x.k - y.k);
    const put = (h: Hit) => { let i = at(b, h.e); if (i < 0) return; if (b.x[i] < h.e) i++; const a = merged!.get(i) || []; a.push(h); merged!.set(i, a); };
    all.forEach((h) => { if (r.mode === 'any') return put({ s: h.s, e: h.e, steps: h.steps }); last[h.k + '/' + h.s] = h; const g = r.parts!.map((_, k) => last[k + '/' + h.s]); if (g.length && g.every((x) => x && h.e - x.e <= span)) { put({ s: h.s, e: h.e, steps: g.flatMap((x) => x!.steps).sort((x, y) => x.e - y.e) }); r.parts!.forEach((_, k) => { last[k + '/' + h.s] = null; }); } });
  }
  const T = r.parts ? null : triggers(r, pair, load, find, o.tf), oneWay = !r.parts && wantEnds && r.side !== 'Both ways' && (r.side !== 'Alert only' || o.alertSide), F = oneWay ? triggers({ ...r, side: 'Alert only', conds: r.conds.filter((c) => !c.f).map(mirror) }, pair, load, find, o.tf) : null, alertOnly = r.side === 'Alert only' && !o.alertSide;
  const bandCond = (r.parts ? r.parts.flatMap((q) => find(q.id, q.v)?.ver.conds || []) : r.conds).flatMap((c) => [c.a, c.b]).find((s) => s.t !== 'num' && s.t !== 'close' && INDICATORS[s.t]?.lines.some((l) => l[0] === 'u') && INDICATORS[s.t].lines.some((l) => l[0] === 'l') && INDICATORS[s.t].on === 'price') || { t: 'BB', p: [30, 2], src: 'Close' as const };
  const W = calc(b, bandCond.t, bandCond.p, bandCond.src);
  const close = (i: number, x: number, why: string) => { if (!pos) return; pos.out = b.x[i]; pos.x = x; pos.why = why; pos.pips = pos.s * (x - pos.en) / P - cost; trades.push(pos); pos = null; };
  const openAt = (i: number, h: Hit, s: 1 | -1) => { pos = { pair, tf: m, s, at: b.x[i], en: b.c[i], hit: h, out: null, x: null, pips: 0, why: '' }; };
  for (let i = start; i <= end; i++) {
    const e = b.x[i], up = W.u[i] != null && b.h[i] >= W.u[i]!, dn = W.l[i] != null && b.l[i] <= W.l[i]!;
    // 1. Does the open trade, or the setup behind it, end on this candle?
    const dir: number = pos ? (pos as Trade).s : setup ? setup.s || o.alertSide || 0 : 0;
    if (dir) {
      const p = pos as Trade | null, s = dir, sl = p && r.sl ? p.en - s * r.sl * P : null, tp = p && r.tp ? p.en + s * r.tp * P : null;
      if (sl != null && (s > 0 ? b.l[i] <= sl : b.h[i] >= sl)) { close(i, s > 0 ? Math.min(sl, b.o[i]) : Math.max(sl, b.o[i]), 'the stop loss was hit'); setup = null; } // a gap fills at the open
      else if (tp != null && (s > 0 ? b.h[i] >= tp : b.l[i] <= tp)) { close(i, tp, 'the take profit was hit'); setup = null; }
      else if (r.exit === 'Opposite band' && (s > 0 ? up : dn)) { close(i, s > 0 ? Math.max(b.o[i], W.u[i]!) : Math.min(b.o[i], W.l[i]!), 'price reached the ' + (s > 0 ? 'upper' : 'lower') + ' band'); setup = null; }
    }
    // 2. Does anything trigger?
    const { fires, near } = T ? T.next(e) : { fires: (merged!.get(i) || []) as Fire[], near: [] as Fire[] }, counts = e > o.from;
    const usable = new Set(fires.map((f) => f.s)).size > 1 ? [] : fires;
    if (T && counts) near.forEach((f) => { const fl = T.filters(f.s, e); if (fl.every((x) => x.ok)) misses.push({ pair, tf: m, s: f.s, e, steps: [...f.steps, ...fl] }); });
    const flip = F ? F.next(e).fires.length > 0 : flips.has(i); if (flip) { ends.push(e); if (!usable.length && r.exit === 'Opposite signal') { if (pos) close(i, b.c[i], 'the opposite signal appeared'); setup = null; } }
    for (const f of usable) {
      const fl = T ? T.filters(f.s, e) : [], pass = fl.every((x) => x.ok), h: Hit = { s: f.s, e, steps: [...f.steps, ...fl] }, s = (f.s || o.alertSide || 0) as 1 | -1 | 0;
      if (pass) hits.push(h); else if (counts) misses.push({ pair, tf: m, s: f.s, e, steps: h.steps });
      if (alertOnly) { if (pass) trades.push({ pair, tf: m, s: 0, at: e, en: b.c[i], hit: h, out: e, x: b.c[i], pips: 0, why: '' }); continue; }
      const p = pos as Trade | null;
      if (p && p.s === s) continue;
      if (p) { if (r.exit === 'Stop or target only') continue; close(i, b.c[i], 'the opposite signal appeared'); }
      else if (setup && (setup.s || o.alertSide) === s) continue;
      setup = r.watch ? h : null; if (pass && s) openAt(i, h, s);
    }
    // 3. Filters that keep being checked can end a trade, or start one late.
    if (r.watch && setup && T) {
      const fl = T.filters(setup.s, e), pass = fl.every((x) => x.ok), p = pos as Trade | null;
      if (p && !pass) close(i, b.c[i], 'a filter stopped agreeing');
      else if (!p && pass) { const h: Hit = { s: setup.s, e, steps: [...setup.steps.filter((x) => !x.c.f), ...fl] }; hits.push(h); openAt(i, h, (setup.s || o.alertSide) as 1 | -1); }
    }
  }
  const p = pos as Trade | null; if (p && end >= 0) p.pips = p.s * (b.c[end] - p.en) / P - cost;
  return { tf: m, trades, open: p, misses, hits, ends };
}

export function stats(tr: Pick<Trade, 'pips'>[], months: number): Stats & { curve: number[] } {
  let eq = 0, pk = 0, dd = 0, gp = 0, gl = 0, w = 0, best = 0, worst = 0; const curve = [0];
  tr.forEach((t, i) => { eq += t.pips; curve.push(eq); pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); if (t.pips > 0) { w++; gp += t.pips; } else gl -= t.pips; best = i ? Math.max(best, t.pips) : t.pips; worst = i ? Math.min(worst, t.pips) : t.pips; });
  const l = tr.length - w; return { n: tr.length, net: eq, dd, win: tr.length ? w / tr.length : 0, pf: gl ? gp / gl : null, rr: w && l && gl ? (gp / w) / (gl / l) : null, avg: tr.length ? eq / tr.length : 0, best, worst, fq: tr.length / Math.max(months, .25), curve };
}
const MONTH = 30.44 * 864e5;
export interface Backtest { name: string; v: number; sid: number; tf: Tf; pairs: string[]; cfg: Config; trades: Trade[]; misses: Miss[]; missN: number; st: Stats; curve: [number, number][]; un: [Stats, Stats] | null; cut: number | null; checks: { t: Cond | null; name?: string; pct: number; blocked: number; n?: number }[] }
/** What one trade costs on a pair, in pips. */
export const costOf = (cfg: Pick<Config, 'spread' | 'spreads' | 'slip'>, pair: string) => (cfg.spread ?? cfg.spreads?.[pair] ?? 0) + 2 * cfg.slip;
/** History only. Nothing in here can send an alert. */
export function backtest(sid: number, name: string, ver: Version, cfg: Config, load: Load, find: Find): Backtest {
  const pairs = cfg.pairs || ver.pairs, months = (cfg.to - cfg.from) / MONTH, tf = cfg.tf || mainTf(ver, find); let trades: Trade[] = [], misses: Miss[] = [];
  const seen = ver.conds.map(() => ({ on: 0, all: 0 })), part = (ver.parts || []).map(() => 0);
  for (const pair of pairs) {
    const cost = costOf(cfg, pair), r = simulate(ver, pair, load, find, { from: cfg.from, to: cfg.to, cost, tf: cfg.tf, alertSide: ver.side === 'Alert only' ? (cfg.side === 'Sell' ? -1 : 1) : undefined });
    trades.push(...r.trades.filter((t) => t.at > cfg.from)); misses.push(...r.misses);
    const b = load(pair, tf), m = mainTf(ver, find), a = at(b, cfg.from) + 1, z = at(b, cfg.to);
    ver.conds.forEach((c, k) => { const x = compile(c.tf === m && !c.f ? { ...c, tf } : c, pair, load); for (let i = a; i <= z; i++) { seen[k].all++; if (x.ok(b.x[i])) seen[k].on++; } });
    (ver.parts || []).forEach((q, k) => { const p = find(q.id, q.v); if (p) part[k] += simulate(p.ver, pair, load, find, { from: cfg.from, to: cfg.to, tf: cfg.tf }).hits.filter((h) => h.e > cfg.from).length; });
  }
  trades.sort((a, b) => (a.out || 0) - (b.out || 0)); misses.sort((a, b) => a.e - b.e);
  const { curve, ...st } = stats(trades, months), cut = cfg.unseen ? cfg.to - (cfg.to - cfg.from) * cfg.unseen / 100 : null, strip = (a: Trade[], m: number) => { const { curve: _, ...s } = stats(a, m); return s; };
  const same = (a: Cond, b: Cond) => condText(a).split(',')[0] === condText(b).split(',')[0] && !!a.f === !!b.f;
  const checks = ver.parts ? ver.parts.map((q, k) => ({ t: null, name: find(q.id, q.v)?.name || 'Deleted strategy', pct: 0, blocked: 0, n: part[k] })) : ver.conds.map((c, k) => ({ t: c, pct: 100 * seen[k].on / Math.max(1, seen[k].all), blocked: misses.filter((q) => q.steps.some((s) => !s.ok && (same(s.c, c) || same(s.c, mirror(c))))).length }));
  return { name, v: ver.v, sid, tf, pairs, cfg, trades, misses: misses.slice(-300), missN: misses.length, st, curve: [[cfg.from, 0], ...trades.map((t, i) => [t.out || cfg.to, curve[i + 1]] as [number, number])], un: cut ? [strip(trades.filter((t) => t.at < cut), months * (1 - cfg.unseen / 100)), strip(trades.filter((t) => t.at >= cut), months * cfg.unseen / 100)] : null, cut, checks };
}

/** What a live strategy sees at time `e`. */
export function rightNow(r: Rules, pair: string, load: Load, find: Find, e: number): { s: 1 | -1 | 0; rows: { c?: Cond; part?: string; ok: boolean; e: number | null; text: string; side?: number }[] } {
  if (r.parts) return { s: 0, rows: r.parts.map((q) => { const p = find(q.id, q.v), h = p ? simulate(p.ver, pair, load, find, { from: e - 90 * 864e5, to: e }).hits.pop() : null; return { part: p?.name || 'Deleted strategy', ok: !!h && e - h.e <= (r.within || 24) * 36e5, e: h ? h.e : null, side: h?.s, text: '' }; }) };
  const T = triggers(r, pair, load, find), b = load(pair, T.tf), z = at(b, e); for (let i = Math.max(1, z - WARM); i <= z; i++) T.next(b.x[i]);
  return T.Q.map((q) => { const rows = [...q.st.map((x, i) => { const seen = r.join === 'order' && i < q.k; return { c: x.c, ok: r.join === 'order' ? seen : x.ok(e), e: seen ? q.seen[i] : null, text: values(x, seen ? q.seen[i] : e, pair) }; }), ...q.fl.map((x) => ({ c: x.c, ok: x.ok(e), e: null, text: values(x, e, pair) }))]; return { s: q.s, rows }; }).sort((a, b2) => b2.rows.filter((x) => x.ok).length - a.rows.filter((x) => x.ok).length)[0];
}

// ---------- words ----------
export function label(s: Spec): string {
  if (s.t === 'close') return 'Price'; if (s.t === 'num') return String(s.v ?? '');
  const d = INDICATORS[s.t]; if (!d) return s.t; const ln = d.lines.find((l) => l[0] === (s.k || 'v'))?.[1] || ''; return d.short + (ln ? ' ' + ln : '') + (s.p.length ? ' (' + s.p.join(', ') + ')' : '') + (s.src && s.src !== 'Close' ? ' of the ' + s.src.toLowerCase() : '');
}
export const condText = (c: Cond) => label(c.a) + ' ' + c.op + ' ' + label(c.b) + (c.tf === 'H4' ? '' : ', ' + TFN[c.tf]);
function triggerText(r: Rules, find: Find): string {
  if (r.parts) { const w = r.within || 24; return r.parts.map((q) => find(q.id, q.v)?.name || 'Deleted strategy').join(r.mode === 'any' ? ' or ' : ' and ') + (r.mode === 'any' ? '' : ', within ' + (w >= 336 ? w / 168 + ' weeks' : w >= 168 ? '1 week' : w >= 48 ? w / 24 + ' days' : w === 24 ? '1 day' : w + ' hours')); }
  const low = (t: string) => (t.startsWith('Price') ? 'p' + t.slice(1) : t), st = r.conds.filter((c) => !c.f), fl = r.conds.filter((c) => c.f);
  return st.map((c, i) => (i ? { order: ', then ', any: ', or ', all: ', and ' }[r.join] + low(condText(c)) : condText(c))).join('') + (fl.length ? '. Only when ' + fl.map((c) => low(condText(c))).join(' and ') : '');
}
/** One sentence on what triggers a strategy and one on what ends it, so two versions never read the same. */
export function describe(r: Rules, find: Find): string {
  if (r.side === 'Alert only') return triggerText(r, find); const e = [...(r.exit === 'Stop or target only' ? [] : ['the ' + r.exit.toLowerCase()]), ...(r.sl ? [r.sl + ' pips of loss'] : []), ...(r.tp ? [r.tp + ' pips of gain'] : [])];
  return triggerText(r, find) + (e.length ? '. Ends at ' + (e.length > 1 ? e.slice(0, -1).join(', ') + ' or ' + e[e.length - 1] : e[0]) : '') + (r.watch && r.conds.some((c) => c.f) && !r.parts ? ', or when a filter stops matching' : '');
}
const num = (v: number, s: Spec, pair: string) => (isPrice(s) ? v.toFixed(dp(pair)) : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : Math.abs(v) < .1 && v ? v.toFixed(5) : v.toFixed(1));
/** The two numbers a condition compared, in words. */
export function values(X: Compiled, e: number, pair: string): string {
  const i = at(X.b, e), c = X.c; if (i < 0 || X.A[i] == null) return 'Not enough history yet';
  const nm = (s: Spec) => (s.t === 'num' ? 'level' : s.t === 'close' ? 'price' : INDICATORS[s.t].lines.length > 1 ? INDICATORS[s.t].lines.find((l) => l[0] === s.k)?.[1] || INDICATORS[s.t].short : label(s)), cap = (t: string) => t[0].toUpperCase() + t.slice(1);
  let a = nm(c.a), v = X.A[i] as number; const w = X.B ? X.B[i] : X.n;
  if (c.op === 'touches' && c.a.t === 'close') { const low = c.b.k === 'l' || (c.b.k !== 'u' && w != null && X.b.c[i] > w); a = low ? 'low' : 'high'; v = low ? X.b.l[i] : X.b.h[i]; }
  return cap(a) + ' ' + num(v, c.a, pair) + ', ' + nm(c.b) + ' ' + (w == null ? 'n/a' : num(w, c.a, pair));
}

/** Everything the "why" screen draws: candles, the strategy's own lines, and each condition with its numbers. */
export function explain(pair: string, tf: Tf, steps: Step[], e: number, out: number | null, load: Load) {
  const b = load(pair, tf), trig = at(b, e), own = steps.filter((s) => s.c.tf === tf), first = Math.min(trig, ...own.map((s) => at(b, s.e))), a = Math.max(0, trig - first > 60 ? trig - 60 : first - 14), o = out == null ? null : at(b, out), z = Math.min(b.c.length, Math.max(trig + 14, Math.min((o == null ? b.c.length : o) + 5, a + 90)));
  const cut = <T,>(x: T[]) => x.slice(a, z), specs = own.flatMap((s) => [s.c.a, s.c.b]).filter((s) => s.t !== 'close' && s.t !== 'num' && INDICATORS[s.t].on === 'price'), uniq = [...new Map(specs.map((s) => [s.t + s.p + s.src, s])).values()];
  const panes = steps.map((s, k) => ({ s, k })).filter(({ s }) => !(s.c.tf === tf && s.c.a.t === 'close')).slice(0, 4).map(({ s, k }) => { const X = compile(s.c, pair, load), i = at(X.b, s.e), g = Math.max(0, i - 23); return { n: k + 1, title: (s.c.a.t === 'close' ? 'Price' : INDICATORS[s.c.a.t].short) + ', ' + TFN[s.c.tf], a: X.A.slice(g, i + 1), b: X.B ? X.B.slice(g, i + 1) : X.A.slice(g, i + 1).map(() => X.n), la: label(s.c.a), lb: label(s.c.b) }; });
  return {
    bars: { t: cut(b.t), x: cut(b.x), o: cut(b.o), h: cut(b.h), l: cut(b.l), c: cut(b.c) }, trig: trig - a, exit: o == null || o >= z ? null : o - a,
    lines: uniq.flatMap((s) => { const r = calc(b, s.t, s.p, s.src); return INDICATORS[s.t].lines.map((l) => ({ k: l[0], t: s.t, v: cut(r[l[0]]) })); }), panes,
    steps: steps.map((s, k) => { const X = compile(s.c, pair, load), i = at(b, s.e), j = at(X.b, s.e), here = s.c.tf === tf && s.c.a.t === 'close', touch = s.c.op === 'touches' && here; return { n: k + 1, t: (s.part ? s.part + ': ' : s.c.f ? 'Filter: ' : '') + condText(s.c), v: values(X, s.e, pair), ok: s.ok, e: s.c.tf === tf ? s.e : j >= 0 ? X.b.t[j] : s.e, other: s.c.tf === tf ? null : s.c.tf, mark: here && i >= a ? { i: i - a, v: touch ? (s.c.b.k === 'l' ? b.l[i] : s.c.b.k === 'u' ? b.h[i] : b.c[i]) : b.c[i], up: touch ? s.c.b.k !== 'l' : false } : null }; }),
  };
}
