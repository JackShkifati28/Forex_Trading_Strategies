// Decides what reaches the phone, and when. The live monitor and the "what you would get" preview both use it.
export interface AlertSettings { quiet: boolean; from: number; to: number; tz: string; limit: number; group: boolean; hold: 'summary' | 'save'; ends: boolean } // limit 0: none
export interface Event { key: string; pair: string; s: number; name: string; at: number; price: string; end?: string }
export interface Note { title: string; body: string; at: number; keys: string[]; away?: boolean }
export interface AlertState { day: string; count: Record<string, number>; held: Event[] }
export const DEFAULT_ALERTS: AlertSettings = { quiet: true, from: 22, to: 7, tz: 'America/New_York', limit: 3, group: true, hold: 'summary', ends: false };
export const fresh = (): AlertState => ({ day: '', count: {}, held: [] });
const fmts = new Map<string, Intl.DateTimeFormat>();
export function local(tz: string, t: number) { let f = fmts.get(tz); if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }); fmts.set(tz, f); } const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value])); return { day: p.year + '-' + p.month + '-' + p.day, hour: Number(p.hour) }; }
export const inQuiet = (s: AlertSettings, t: number) => { if (!s.quiet || s.from === s.to) return false; const h = local(s.tz, t).hour; return s.from > s.to ? h >= s.from || h < s.to : h >= s.from && h < s.to; };
export const sideName = (s: number) => (s > 0 ? 'BUY' : s < 0 ? 'SELL' : 'ALERT');
const one = (e: Event) => (e.end ? 'Ended: ' : '') + sideName(e.s) + ' ' + e.pair.replace('_', '/');
const list = (a: Event[]) => a.slice(0, 6).map(one).join(', ') + (a.length > 6 ? ' and ' + (a.length - 6) + ' more' : '');
/** Mutates `st`. `events` are the signals found in one check, at time `now`. */
export function decide(events: Event[], s: AlertSettings, st: AlertState, now: number): Note[] {
  const out: Note[] = [], day = local(s.tz, now).day; if (st.day !== day) { st.day = day; st.count = {}; }
  const quiet = inQuiet(s, now);
  if (!quiet && st.held.length) { const h = st.held; st.held = []; out.push({ title: 'While you were away: ' + h.length + (h.length === 1 ? ' signal' : ' signals'), body: list(h), at: now, keys: h.map((e) => e.key), away: true }); }
  const pass = events.filter((e) => { const n = (st.count[e.pair] = (st.count[e.pair] || 0) + 1); return !s.limit || n <= s.limit; }); if (!pass.length) return out;
  if (quiet) { if (s.hold === 'summary') st.held.push(...pass); return out; }
  if (s.group && pass.length > 1) out.push({ title: pass.length + ' signals together', body: list(pass), at: now, keys: pass.map((e) => e.key) });
  else pass.forEach((e) => out.push({ title: one(e), body: e.end || e.name + ' at ' + e.price, at: now, keys: [e.key] }));
  return out;
}
export function preview(events: Event[], s: AlertSettings, now: number) {
  const st = fresh(), notes: Note[] = [], by = new Map<number, Event[]>(); events.forEach((e) => by.set(e.at, [...(by.get(e.at) || []), e]));
  const times = [...by.keys()].sort((a, b) => a - b), start = times[0] ?? now, all = new Set(times); for (let t = Math.ceil(start / 36e5) * 36e5; t <= now; t += 36e5) all.add(t); // hourly ticks deliver morning summaries
  [...all].sort((a, b) => a - b).forEach((t) => notes.push(...decide(by.get(t) || [], s, st, t)));
  const told = new Set(notes.flatMap((n) => n.keys)); return { signals: events.length, notes: notes.reverse(), silent: events.length - told.size - st.held.length, waiting: st.held.length };
}
