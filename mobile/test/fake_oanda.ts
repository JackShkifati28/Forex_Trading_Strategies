// A stand-in for OANDA that serves sample prices in OANDA's own format, with a clock the test moves.
import { createServer } from 'node:http'; import type { AddressInfo } from 'node:net'; import { SAMPLE_PAIRS, SamplePrices } from '../shared/sample.ts'; import type { Tf } from '../shared/types.ts';
export async function fakeOanda(clock: { now: number }, extra = 0) {
  const more = Array.from({ length: extra }, (_, i) => 'X' + String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)) + '_USD'), real = (n: string) => (more.includes(n) ? SAMPLE_PAIRS[more.indexOf(n) % 8] : n);
  const p = new SamplePrices(() => clock.now), o = { url: '', calls: 0, mode: 'ok' as 'ok' | 'auth' | 'busy', busy: 0, stop: () => s.close() };
  const s = createServer(async (q, r) => {
    o.calls++; const u = new URL(q.url!, 'http://x'), send = (c: number, v: unknown) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(v)); };
    if (q.headers.authorization !== 'Bearer test-token' || o.mode === 'auth') return send(401, { errorMessage: 'Insufficient authorization to perform request.' }); if (o.busy > 0) { o.busy--; return send(503, {}); }
    if (u.pathname.endsWith('/instruments')) return send(200, { instruments: [...[...SAMPLE_PAIRS, ...more].map((name) => ({ name, type: 'CURRENCY' })), { name: 'XAU_USD', type: 'METAL' }] });
    if (u.pathname.endsWith('/pricing')) return send(200, { prices: (await p.quotes()).map((x) => ({ instrument: x.pair, time: String(clock.now / 1000), bids: [{ price: String(x.price - .00005) }], asks: [{ price: String(x.price + .00005) }] })) });
    if (u.searchParams.get('price') === 'BA') return send(200, { candles: [1, 2, 6].map((n) => ({ complete: true, bid: { c: '1.10000' }, ask: { c: (1.1 + n / 1e4).toFixed(5) } })) });
    const m = u.pathname.match(/instruments\/(\w+)\/candles/)!, tf = u.searchParams.get('granularity') as Tf, from = Number(u.searchParams.get('from')) * 1000, inc = u.searchParams.get('includeFirst') !== 'False', n = Number(u.searchParams.get('count')); await p.ensure(real(m[1]), [tf]); const b = p.load(real(m[1]), tf), c: unknown[] = [];
    if (n > 5000) return send(400, {}); for (let i = 0; i < b.t.length && c.length < n; i++) if (b.t[i] > from || (inc && b.t[i] === from)) c.push({ complete: true, volume: b.v[i], time: (b.t[i] / 1000).toFixed(9), mid: { o: b.o[i].toFixed(5), h: b.h[i].toFixed(5), l: b.l[i].toFixed(5), c: b.c[i].toFixed(5) } });
    if (c.length < n) c.push({ complete: false, volume: 1, time: ((b.x[b.x.length - 1]) / 1000).toFixed(9), mid: { o: '9', h: '9', l: '9', c: '9' } }); send(200, { candles: c });
  }); await new Promise<void>((k) => s.listen(0, '127.0.0.1', k)); o.url = 'http://127.0.0.1:' + (s.address() as AddressInfo).port; return o;
}
