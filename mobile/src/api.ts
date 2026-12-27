// The app talks to one of two things through the same calls: your server, or the same code running here on made-up prices.
import { MemoryStore, Service, type Method } from '../shared/service.ts';
import { SamplePrices } from '../shared/sample.ts';
export type Out<K extends Method> = Awaited<ReturnType<Service[K]>>;
export type Arg<K extends Method> = Parameters<Service[K]> extends [] ? Record<string, never> : Parameters<Service[K]>[0];
export interface PushInfo { key: string; devices: { id: string; label: string; added: number }[] }
export interface Client { demo: boolean; call<K extends Method>(k: K, a?: Arg<K>): Promise<Out<K>>; raw<T>(path: string, a?: unknown): Promise<T> }
export class ApiError extends Error { status: number; constructor(m: string, status: number) { super(m); this.status = status; } }
export function remote(base: string, code: string): Client {
  const raw = async <T,>(path: string, a: unknown = {}): Promise<T> => {
    let r: Response; try { r = await fetch(base + '/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + code }, body: JSON.stringify(a) }); } catch { throw new ApiError('Your server can\u2019t be reached. Check your connection.', 0); }
    let v: unknown; try { v = await r.json(); } catch { throw new ApiError('That address did not answer like your server.', r.status || 1); } if (!r.ok) throw new ApiError((v as { error?: string }).error || 'Something went wrong.', r.status); return v as T;
  };
  return { demo: false, raw, call: (k, a) => raw(k, a) };
}
export async function demo(onNote: (title: string, body: string) => void): Promise<Client> {
  const service = new Service({ store: new MemoryStore(), prices: new SamplePrices(), deliver: async (n) => { onNote(n.title, n.body); return { sent: 1 }; }, config: { push: false, telegram: true } });
  await service.setup({ back: 60 }); setInterval(() => { service.tick().catch(() => {}); }, 60000);
  return { demo: true, raw: async () => { throw new ApiError('Not in the sample version.', 400); }, call: async (k, a) => { await new Promise((r) => setTimeout(r, 0)); return structuredCloneSafe(await (service[k] as (x: unknown) => Promise<unknown>).call(service, a ?? {})) as never; } };
}
const structuredCloneSafe = <T,>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T)); // same shape as over the network
