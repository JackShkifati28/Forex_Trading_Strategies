// Sends a note to the phone (Home Screen web app or native app) and, if set up, to Telegram.
import webpush from 'web-push'; import type { Store, Deliver } from '../shared/service.ts'; import type { Note } from '../shared/alerts.ts';
export type Device = { id: string; label: string; added: number; web?: { endpoint: string; keys: { p256dh: string; auth: string } }; expo?: string };
const HOSTS = [/^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
export class Notifier {
  store: Store; key: string; private tg?: { token: string; chat: string }; private sendWeb: (d: NonNullable<Device['web']>, body: string) => Promise<unknown>;
  constructor(store: Store, o: { subject: string; telegram?: { token: string; chat: string }; sendWeb?: Notifier['sendWeb'] }) {
    this.store = store; this.tg = o.telegram; let k = store.get<{ publicKey: string; privateKey: string }>('vapid'); if (!k) { k = webpush.generateVAPIDKeys(); store.set('vapid', k); } this.key = k.publicKey;
    this.sendWeb = o.sendWeb || ((d, body) => webpush.sendNotification(d, body, { vapidDetails: { subject: o.subject, publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 6 * 3600, urgency: 'high', timeout: 15000 }));
  }
  devices(): Device[] { return this.store.get<Device[]>('devices') || []; }
  add(d: { label?: string; web?: Device['web']; expo?: string }) {
    let id: string; const label = String(d.label || 'Phone').slice(0, 40);
    if (d.web) { const u = new URL(String(d.web.endpoint)); if (u.protocol !== 'https:' || u.port || !HOSTS.some((h) => h.test(u.hostname))) throw new Error('That is not a phone notification address.'); id = u.href; d.web = { endpoint: u.href, keys: { p256dh: String(d.web.keys?.p256dh), auth: String(d.web.keys?.auth) } }; }
    else if (d.expo && /^Expo(nent)?PushToken\[[\w-]+\]$/.test(d.expo)) id = d.expo; else throw new Error('That is not a phone notification address.');
    this.store.set('devices', [...this.devices().filter((x) => x.id !== id), { id, label, added: Date.now(), web: d.web, expo: d.expo }].slice(-10)); return { ok: true };
  }
  remove(id: string) { this.store.set('devices', this.devices().filter((x) => x.id !== id)); return { ok: true }; }
  deliver: Deliver = async (n, where) => {
    let sent = 0; const errors: string[] = [];
    if (where !== 'Telegram') { const all = this.devices(); if (!all.length) errors.push('No phone has notifications turned on'); await Promise.all(all.map(async (d) => { try { if (d.web) await this.sendWeb(d.web, JSON.stringify({ title: n.title, body: n.body, key: n.keys.length === 1 ? n.keys[0] : null })); else await this.expo(d.expo!, n); sent++; } catch (e) { const code = (e as { statusCode?: number }).statusCode; if (code === 404 || code === 410) this.remove(d.id); errors.push(d.label + ': ' + (code ? 'refused with ' + code : 'could not be reached')); } })); }
    if (where !== 'Phone') { if (!this.tg) errors.push('Telegram is not set up on the server'); else try { const r = await fetch(`https://api.telegram.org/bot${this.tg.token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: this.tg.chat, text: n.title + '\n' + n.body }), signal: AbortSignal.timeout(15000) }); if (r.ok) sent++; else errors.push('Telegram refused with ' + r.status); } catch { errors.push('Telegram could not be reached'); } }
    return { sent, ...(errors.length ? { error: errors.join('. ') } : {}) };
  };
  private async expo(to: string, n: Note) { const r = await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, title: n.title, body: n.body, sound: 'default', priority: 'high', data: { key: n.keys[0] } }), signal: AbortSignal.timeout(15000) }); if (!r.ok) throw Object.assign(new Error(), { statusCode: r.status }); const d = ((await r.json()) as { data: { status: string; details?: { error?: string } } }).data; if (d.status === 'error') throw Object.assign(new Error(), { statusCode: d.details?.error === 'DeviceNotRegistered' ? 410 : 400 }); }
}
