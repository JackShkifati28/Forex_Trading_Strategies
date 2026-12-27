import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Client, Out } from './api';
export type Tab = 'live' | 'views' | 'strategies' | 'backtest' | 'chart';
export interface Entry { key: number; name: string; tab: Tab; params: Record<string, any> }
export interface Ctx { api: Client; state: Out<'state'>; reload: () => Promise<void>; bump: number; go: (name: string, params?: Record<string, any>, tab?: Tab) => void; root: (tab: Tab, params?: Record<string, any>) => void; back: () => void; backLabel: string; toast: (s: string) => void; signOut: () => void }
export const AppContext = createContext<Ctx>(null as never); export const useApp = () => useContext(AppContext);
export const Shown = createContext(true);
/** Loads data for a screen, again when the screen comes back into view, when something was saved, and every minute. */
export function useLoad<T>(f: () => Promise<T>, deps: unknown[], every = 60000) {
  const { bump } = useApp(), shown = useContext(Shown), [data, setData] = useState<T | null>(null), [error, setError] = useState<string | null>(null), n = useRef(0), fn = useRef(f); fn.current = f;
  const load = useCallback(async () => { const k = ++n.current; try { const d = await fn.current(); if (k === n.current) { setData(d); setError(null); } } catch (e) { if (k === n.current) setError((e as Error).message); } }, []);
  useEffect(() => { if (!shown) return; load(); if (!every) return; const t = setInterval(load, every); return () => clearInterval(t); }, [shown, bump, every, load, ...deps]); // eslint-disable-line
  return { data, error, load, setData };
}
/** Runs an action, shows what went wrong, and blocks a second tap while it is running. */
export function useAct() { const { toast } = useApp(), [busy, setBusy] = useState(false), r = useRef(false); const act = useCallback(async (f: () => Promise<unknown>) => { if (r.current) return; r.current = true; setBusy(true); try { await f(); } catch (e) { toast((e as Error).message); } finally { r.current = false; setBusy(false); } }, [toast]); return { busy, act }; }
