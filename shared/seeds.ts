import type { Cond, Rules, Spec, Strategy } from './types.ts';
// The two strategies the Telegram bot runs, plus examples to start from.
export function seeds(pairs: string[], now: number): Strategy[] {
  const px: Spec = { t: 'close', p: [] }, bb: Spec = { t: 'BB', p: [30, 2], src: 'Close', k: 'l' }, st = (k: string): Spec => ({ t: 'STOCH', p: [7, 10, 3], k }), ema = (n: number): Spec => ({ t: 'EMA', p: [n], src: 'Close', k: 'v' });
  const month: Cond = { a: st('k'), op: 'is above', b: st('d'), tf: 'M', f: true }, base = { side: 'Both ways', pairs, exit: 'Opposite band', sl: 0, tp: 0, watch: true } as const, some = (a: string[]) => { const r = a.filter((x) => pairs.includes(x)); return r.length ? r : pairs.slice(0, 1); };
  const make = (id: number, name: string, r: Rules): Strategy => ({ id, name, rep: 'Every time', send: 'Phone', vers: [{ v: 1, made: now, ...r }], live: null, log: [] });
  return [
    make(1, '4H Retrace', { ...base, join: 'order', conds: [{ a: px, op: 'touches', b: bb, tf: 'H4' }, { a: px, op: 'is above', b: ema(20), tf: 'H4' }, month] }),
    make(2, 'Forex-Band-touch 4H', { ...base, join: 'all', conds: [{ a: px, op: 'touches', b: bb, tf: 'H4' }, month] }),
    make(3, 'RSI dip in an uptrend', { ...base, side: 'Buy', pairs: some(['EUR_USD', 'GBP_USD', 'AUD_USD']), join: 'all', conds: [{ a: { t: 'RSI', p: [14], src: 'Close', k: 'v' }, op: 'crosses above', b: { t: 'num', p: [], v: 35 }, tf: 'H4' }, { a: px, op: 'is above', b: ema(50), tf: 'D', f: true }], sl: 60, watch: false }),
    make(4, 'Retrace backed by band touch', { ...base, join: 'all', conds: [], parts: [{ id: 1, v: 1 }, { id: 2, v: 1 }], mode: 'agree', within: 168, watch: false }),
  ];
}
