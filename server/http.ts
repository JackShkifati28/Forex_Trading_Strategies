import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'; import { createHash, timingSafeEqual } from 'node:crypto'; import { createReadStream, statSync } from 'node:fs'; import { extname, join, normalize, sep } from 'node:path'; import { createGzip, gzipSync } from 'node:zlib';
import { METHODS, Oops, type Method, type Service } from '../shared/service.ts'; import type { Notifier } from './notify.ts';
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'", 'strict-transport-security': 'max-age=31536000' };
const hash = (s: string) => createHash('sha256').update(s).digest();
export function serve(o: { service: Service; notifier: Notifier; code: string; web?: string; proxied?: boolean }) {
  const want = hash(o.code), fails = new Map<string, { n: number; until: number }>(); const methods = new Set<string>(METHODS);
  const json = (req: IncomingMessage, res: ServerResponse, status: number, v: unknown) => { const b = Buffer.from(JSON.stringify(v ?? null)), z = b.length > 2000 && /gzip/.test(String(req.headers['accept-encoding'])); res.writeHead(status, { ...SAFE, 'content-type': 'application/json', 'cache-control': 'no-store', ...(z ? { 'content-encoding': 'gzip' } : {}) }); res.end(z ? gzipSync(b) : b); };
  const body = (req: IncomingMessage) => new Promise<string>((ok, no) => { let s = 0; const a: Buffer[] = []; req.on('data', (c: Buffer) => { s += c.length; if (s > 262144) { no(new Oops('That request is too large.')); req.destroy(); } else a.push(c); }); req.on('end', () => ok(Buffer.concat(a).toString())); req.on('error', no); });
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://x'), path = decodeURIComponent(url.pathname);
      if (path === '/healthz') { const h = o.service.health(), fresh = !!h.checkAt && Date.now() - h.checkAt < 10 * 6e4; return json(req, res, fresh ? 200 : 503, { checking: fresh }); }
      if (path.startsWith('/api/')) {
        if (req.method !== 'POST' || !/^application\/json/.test(String(req.headers['content-type']))) return json(req, res, 405, { error: 'Use POST.' });
        const ip = (o.proxied && String(req.headers['x-forwarded-for'] || '').split(',').pop()!.trim()) || req.socket.remoteAddress || '', f = fails.get(ip), now = Date.now(); if (f && f.until > now) return json(req, res, 429, { error: 'Too many wrong codes. Wait a few minutes and try again.' });
        const got = String(req.headers.authorization || '').replace(/^Bearer /, ''); if (!timingSafeEqual(hash(got), want)) { const n = (f?.n || 0) + 1; if (fails.size > 5000) fails.clear(); fails.set(ip, { n, until: n >= 8 ? now + Math.min(36e5, 6e4 * 2 ** (n - 8)) : 0 }); return json(req, res, 401, { error: 'That access code is not right.' }); } fails.delete(ip);
        const name = path.slice(5), arg = JSON.parse((await body(req)) || '{}') || {};
        if (name === 'pushKey') return json(req, res, 200, { key: o.notifier.key, devices: o.notifier.devices().map((d) => ({ id: d.id, label: d.label, added: d.added })) });
        if (name === 'pushAdd') { try { return json(req, res, 200, o.notifier.add(arg)); } catch (e) { throw new Oops((e as Error).message); } } if (name === 'pushRemove') return json(req, res, 200, o.notifier.remove(String(arg.id)));
        if (!methods.has(name)) return json(req, res, 404, { error: 'Unknown request.' }); return json(req, res, 200, await (o.service[name as Method] as (a: unknown) => Promise<unknown>)(arg));
      }
      if (!o.web || (req.method !== 'GET' && req.method !== 'HEAD')) return json(req, res, 404, { error: 'Not found.' });
      let file = normalize(join(o.web, path)); if (file !== normalize(o.web) && !file.startsWith(normalize(o.web + sep))) return json(req, res, 404, { error: 'Not found.' }); if (path === '/' ) file = join(o.web, 'index.html');
      let ok = false; try { ok = statSync(file).isFile(); } catch { /* not there */ } if (!ok) return json(req, res, 404, { error: 'Not found.' });
      const type = TYPES[extname(file)] || 'application/octet-stream', z = /text|json|svg/.test(type) && /gzip/.test(String(req.headers['accept-encoding'])); res.writeHead(200, { ...SAFE, 'content-type': type, 'cache-control': path.startsWith('/_expo/') || path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', ...(z ? { 'content-encoding': 'gzip' } : {}) }); if (req.method === 'HEAD') return res.end(); const s = createReadStream(file); s.on('error', () => res.destroy()); if (z) s.pipe(createGzip()).pipe(res); else s.pipe(res);
    } catch (e) { const oops = e instanceof Oops, bad = e instanceof SyntaxError || e instanceof URIError; if (!oops && !bad) console.error(new Date().toISOString(), (e as Error).stack); if (!res.headersSent) json(req, res, oops || bad ? 400 : 502, { error: oops ? e.message : bad ? 'That request could not be read.' : /OANDA/.test((e as Error).message) ? (e as Error).message + '.' : 'Something went wrong on the server.' }); else res.destroy(); }
  });
}
