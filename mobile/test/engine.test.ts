import test from 'node:test'; import assert from 'node:assert/strict';
import { INDICATORS, calc } from '../shared/indicators.ts'; import { samplePrices, SAMPLE_PAIRS } from '../shared/sample.ts';
import { at, backtest, compile, explain, finder, mirror, rightNow, simulate } from '../shared/engine.ts'; import { seeds } from '../shared/seeds.ts'; import type { Rules } from '../shared/types.ts';
const now = Date.UTC(2026, 11, 25, 20), load = samplePrices(now), S = seeds(SAMPLE_PAIRS, now), find = finder(S), Y = 365 * 864e5;
test('every indicator draws finite values and never looks ahead', () => {
  const b = load('EUR_USD', 'H4'), n = 1200, cut = (k: number) => Object.fromEntries(Object.entries(b).map(([q, a]) => [q, (a as number[]).slice(0, k)])) as unknown as typeof b, A = cut(n), B = cut(n + 150);
  for (const [t, d] of Object.entries(INDICATORS)) { const p = d.params.map((q) => q[1]), x = calc(A, t, p), y = calc(B, t, p); for (const [k] of d.lines) { assert.ok(x[k], t + k); assert.equal(x[k].length, n, t); assert.ok(Number.isFinite(x[k][n - 1] as number), t + ' ' + k + ' ' + x[k][n - 1]); for (let i = 0; i < n; i++) if (x[k][i] !== y[k][i]) assert.fail(t + ' ' + k + ' changes later at ' + i); } }
});
test('known indicator values', () => {
  const c = [1, 2, 3, 4, 5, 4, 3, 2, 3, 4], b = { t: c, x: c, o: c, h: c.map((x) => x + 1), l: c.map((x) => x - 1), c, v: c.map(() => 10) };
  assert.equal(calc(b, 'SMA', [3]).v[4], 4); assert.ok(Math.abs((calc(b, 'BB', [3, 2]).u[4] as number) - (4 + 2 * Math.sqrt(2 / 3))) < 1e-9); assert.equal(calc(b, 'EMA', [3]).v[2], 2.25); assert.equal(calc(b, 'WMA', [3]).v[2], 14 / 6); assert.equal(calc(b, 'DC', [3]).u[4], 6);
});
test('signals only use closed candles, and every condition holds when it says so', () => {
  let n = 0; for (const s of S) for (const v of s.vers) for (const p of v.pairs) for (const h of simulate(v, p, load, find, { from: now - Y, to: now }).hits) for (const q of h.steps) { n++; assert.ok(q.e <= h.e); assert.ok(compile(q.c, p, load).ok(q.e)); } assert.ok(n > 300);
});
test('running candle by candle gives the same signals as running once', () => {
  const v = S[0].vers[0], b = load('GBP_USD', 'H4'), z = b.x.length - 1, from = b.x[z - 120], all = simulate(v, 'GBP_USD', load, find, { from, to: now }), one = new Set<string>();
  for (let i = z - 120; i <= z; i++) { const r = simulate(v, 'GBP_USD', load, find, { from, to: b.x[i] }); [...r.trades, r.open].forEach((t) => t && one.add(t.at + '/' + t.s)); }
  assert.deepEqual([...one].sort(), [...all.trades, all.open].filter((t) => !!t).map((t) => t!.at + '/' + t!.s).sort());
});
test('SELL rules are the BUY rules turned over twice', () => { for (const s of S) for (const v of s.vers) for (const c of v.conds) assert.deepEqual(mirror(mirror(c)), c); });
test('costs, unseen period and explanations', () => {
  const v = S[0].vers[0], cfg = { pairs: null, tf: null, from: now - Y, to: now, spread: 0, slip: 0, unseen: 30, side: 'Buy' as const }, a = backtest(1, 'x', v, cfg, load, find), b = backtest(1, 'x', v, { ...cfg, spread: 1, slip: .5 }, load, find);
  assert.ok(a.st.n > 20); assert.ok(Math.abs(a.st.net - b.st.net - 2 * a.st.n) < 1e-6); assert.equal(a.un![0].n + a.un![1].n, a.st.n); assert.ok(a.trades.every((t) => t.at > cfg.from && t.out! > t.at));
  const t = a.trades[3], x = explain(t.pair, t.tf, t.hit.steps, t.hit.e, t.out, load); assert.equal(x.steps.length, 3); assert.equal(x.bars.x[x.trig], t.at); assert.equal(x.bars.c[x.trig], t.en); assert.ok(a.misses.every((m) => m.steps.some((q) => !q.ok)));
});
test('combined strategies', () => { const v = S.find((s) => s.vers[0].parts)!.vers[0], r = backtest(9, 'c', v, { pairs: null, tf: null, from: now - Y, to: now, spread: 1, slip: 0, unseen: 0, side: 'Buy' }, load, find), any = backtest(9, 'c', { ...v, mode: 'any' }, r.cfg, load, find); assert.ok(r.st.n > 3 && any.st.n >= r.st.n); assert.equal(rightNow(v, 'EUR_USD', load, find, now).rows.length, 2); });
test('stop loss and take profit', () => {
  const r: Rules = { side: 'Buy', pairs: ['EUR_USD'], join: 'all', conds: [{ a: { t: 'RSI', p: [14], k: 'v' }, op: 'crosses above', b: { t: 'num', p: [], v: 50 }, tf: 'H4' }], exit: 'Stop or target only', sl: 40, tp: 40, watch: false }, x = simulate(r, 'EUR_USD', load, find, { from: now - Y, to: now }); assert.ok(x.trades.length > 10); for (const t of x.trades) assert.ok(t.pips <= 40.0001 && (t.pips > 39.99 || t.pips <= -39.99)); assert.ok(at(load('EUR_USD', 'H4'), now) > 0);
});
test('a one-way strategy ends when its own conditions appear upside down', () => {
  const one = { ...S[0].vers[0], side: 'Buy' as const, join: 'all' as const, watch: false, exit: 'Opposite signal' as const, conds: [{ a: { t: 'close', p: [] }, op: 'crosses above' as const, b: { t: 'EMA', p: [20], src: 'Close' as const, k: 'v' }, tf: 'H4' as const }] }, o = { from: 0, to: Infinity };
  const a = simulate(one, 'EUR_USD', load, find, o), both = simulate({ ...one, side: 'Both ways' }, 'EUR_USD', load, find, o), key = (t: { at: number; out: number | null }) => t.at + '/' + t.out; const buys = new Set(both.trades.filter((t) => t.s > 0).map(key)); assert.ok(a.trades.length > 20); assert.ok(a.trades.slice(1).every((t) => t.s === 1 && buys.has(key(t))));
});
