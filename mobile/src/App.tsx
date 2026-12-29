import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { ActivityIndicator, AppState, BackHandler, Platform, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import Svg, { Path } from 'react-native-svg';
import { LookContext, ThemeContext, themes, useTheme, type Look } from './theme';
import { ApiError, demo, remote, type Client, type Out } from './api';
import { AppContext, Shown, type Ctx, type Entry, type Tab } from './ctx';
import { Btn, T, Tap } from './ui';
import { read, write } from './storage';
import { onOpen } from './push';
import { Journal, Live, Why } from './screens/live';
import { Controls, Health, Settings } from './screens/settings';
import { Views } from './screens/views';
import { Strategies, StrategyScreen } from './screens/strategies';
import { Build, Combine } from './screens/build';
import { Backtest, Result, RunWhy } from './screens/backtest';
import { Chart, Indicators, Markets } from './screens/chart';
import { Connect } from './screens/connect';
const SCREENS: Record<string, [ComponentType<any>, string]> = { live: [Live, 'Live'], why: [Why, 'Signal'], health: [Health, 'Monitoring health'], controls: [Controls, 'Alert settings'], settings: [Settings, 'Settings'], journal: [Journal, 'Journal'], views: [Views, 'Views'], strategies: [Strategies, 'All strategies'], strategy: [StrategyScreen, 'Strategy'], build: [Build, 'Editor'], combine: [Combine, 'Editor'], backtest: [Backtest, 'Backtest'], result: [Result, 'Backtest results'], runwhy: [RunWhy, 'Trade'], chart: [Chart, 'Chart'], markets: [Markets, 'Markets'], indicators: [Indicators, 'Indicators'] };
const TABS: [Tab, string, string][] = [['live', 'Live', 'M12 13v8M12 11.5h.01M8.5 9.5a4.9 4.9 0 0 1 7 0M5 6a9.9 9.9 0 0 1 14 0'], ['views', 'Views', 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'], ['strategies', 'Strategies', 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4v6M8 14v6'], ['backtest', 'Backtest', 'M4 5v5h5M4.6 10a8 8 0 1 1-.4 4M12 8v4.5l3 1.8'], ['chart', 'Chart', 'M7 3v4M7 16v5M17 3v5M17 15v6M4.8 7h4.4v9H4.8zM14.8 8h4.4v7h-4.4z']];
const DEMO = process.env.EXPO_PUBLIC_DEMO === '1', WEB = Platform.OS === 'web' && !DEMO; // in the shared sample page there is no browser history to use
/** The shared sample page can also be told a theme by the page around it. */
function usePageTheme() { const get = () => (DEMO && Platform.OS === 'web' ? document.documentElement.dataset.theme : undefined), [set, put] = useState(get); useEffect(() => { if (!DEMO || Platform.OS !== 'web') return; const o = new MutationObserver(() => put(get())); o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); return () => o.disconnect(); }, []); return set; } // eslint-disable-line
export default function App() {
  const phone = useColorScheme(), page = usePageTheme(), [look, put] = useState<Look | null>(null), dark = (look && look !== 'auto' ? look : page || phone) === 'dark', t = dark ? themes.dark : themes.light;
  useEffect(() => { read('look').then((v) => put(v === 'light' || v === 'dark' ? v : 'auto')); }, []);
  useEffect(() => { if (Platform.OS !== 'web' || !look) return; const r = document.documentElement; r.style.background = document.body.style.background = t.bg; r.style.colorScheme = t.dark ? 'dark' : 'light'; document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', t.bg)); }, [t, look]);
  const looks = useMemo(() => ({ look: look || 'auto' as const, setLook: (l: Look) => { put(l); write('look', l === 'auto' ? null : l); } }), [look]);
  return <SafeAreaProvider><LookContext.Provider value={looks}><ThemeContext.Provider value={t}><StatusBar style={dark ? 'light' : 'dark'} />{look ? <Root /> : <View style={{ flex: 1, backgroundColor: t.bg }} />}</ThemeContext.Provider></LookContext.Provider></SafeAreaProvider>;
}
function Root() {
  const t = useTheme(), [api, setApi] = useState<Client | null>(null), [ask, setAsk] = useState<string | null>(null), note = useRef<(s: string) => void>(() => {}), startDemo = useCallback(() => { demo((a, b) => note.current(a + '. ' + b)).then(setApi); }, []);
  useEffect(() => { (async () => { if (DEMO) return startDemo(); const code = await read('code'); if (!code) return setAsk(''); setApi(remote((await read('url')) || '', code)); })(); }, [startDemo]);
  const out = useCallback((m = '') => { write('code', null); setApi(null); setAsk(m); if (DEMO) startDemo(); }, [startDemo]);
  return <View style={{ flex: 1, backgroundColor: t.soft, alignItems: 'center' }}><View style={{ flex: 1, width: '100%', maxWidth: 600, backgroundColor: t.bg }}>{api ? <Main api={api} note={note} signOut={out} /> : ask != null ? <Connect message={ask} onReady={setApi} onDemo={startDemo} /> : <Wait />}</View></View>;
}
const Wait = () => { const t = useTheme(); return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator color={t.mut} accessibilityLabel="Loading" /></View>; };
function Main({ api, note, signOut }: { api: Client; note: { current: (s: string) => void }; signOut: (m?: string) => void }) {
  const t = useTheme(), [state, setState] = useState<Out<'state'> | null>(null), [err, setErr] = useState(''), [bump, setBump] = useState(0), id = useRef(1), [stack, setStack] = useState<Entry[]>([{ key: 1, name: 'live', tab: 'live', params: {} }]), depth = useRef(1), [msg, setMsg] = useState<string | null>(null), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = useCallback(async () => { try { setState(await api.call('state')); setErr(''); } catch (e) { if (e instanceof ApiError && e.status === 401) signOut(e.message); else setErr((e as Error).message); } }, [api, signOut]), reload = useCallback(async () => { await refresh(); setBump((b) => b + 1); }, [refresh]);
  useEffect(() => { refresh(); const k = setInterval(refresh, 60000), s = AppState.addEventListener('change', (x) => { if (x === 'active') reload(); }); return () => { clearInterval(k); s.remove(); }; }, [refresh, reload]);
  const toast = useCallback((s: string) => { setMsg(s); clearTimeout(timer.current); timer.current = setTimeout(() => setMsg(null), Math.max(3200, s.length * 70)); }, []); note.current = toast;
  const push = useCallback((name: string, tab: Tab | null, { replace, ...params }: Record<string, any>) => { const key = ++id.current; setStack((s) => [...(replace ? s.slice(0, -1) : s), { key, name, tab: tab || s[s.length - 1].tab, params }]); if (!replace) { depth.current++; if (WEB) try { history.pushState({ d: depth.current }, ''); } catch { /* fine without it */ } } }, []), pop = useCallback(() => { setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)); }, []);
  const back = useCallback(() => { if (depth.current <= 1) return; if (WEB) history.back(); else { depth.current--; pop(); } }, [pop]);
  useEffect(() => { if (WEB) { try { history.replaceState({ d: 1 }, ''); } catch { /* fine without it */ } const f = (e: PopStateEvent) => { const to = Math.max(1, (e.state as { d?: number } | null)?.d || 1); const n = depth.current - to; depth.current = to; if (n > 0) setStack((s) => s.slice(0, Math.max(1, s.length - n))); }; addEventListener('popstate', f); return () => removeEventListener('popstate', f); } const h = BackHandler.addEventListener('hardwareBackPress', () => { if (depth.current <= 1) return false; back(); return true; }); return () => h.remove(); }, [back]);
  useEffect(() => onOpen((key) => push(key ? 'why' : 'live', 'live', key ? { key } : {})), [push]);
  const prev = stack[stack.length - 2], ctx = useMemo<Ctx | null>(() => (state ? { api, state, reload, bump, go: (n, p = {}, tab) => push(n, tab || null, p), root: (tab, p = {}) => push(tab, tab, p), back, backLabel: prev ? SCREENS[prev.name][1] : 'Back', toast, signOut } : null), [api, state, reload, bump, push, back, prev, toast, signOut]);
  const top = stack[stack.length - 1]; if (!ctx) return err ? <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 14 }}><T s={18} b={700}>{err}</T><Btn onPress={refresh}>Try again</Btn><Btn tone="ink" onPress={() => signOut()}>Use another access code</Btn></View> : <Wait />;
  return <AppContext.Provider value={ctx}><View style={{ flex: 1 }}>{stack.slice(-6).map((e) => { const C = SCREENS[e.name][0], on = e === top; return <View key={e.key} aria-hidden={!on} style={{ flex: 1, display: on ? 'flex' : 'none' }}><Shown.Provider value={on}><C params={e.params} /></Shown.Provider></View>; })}{err ? <View style={{ backgroundColor: t.deadbg, padding: 10 }}><T s={14} b={600} c="dn">{err + ' Showing the last data.'}</T></View> : null}{msg ? <View aria-live="polite" style={{ position: 'absolute', left: 16, right: 16, bottom: 12 }}><Tap label={msg} onPress={() => setMsg(null)} style={{ backgroundColor: t.ink, borderRadius: 12, padding: 14 }}><T b={600} c="bg">{msg}</T></Tap></View> : null}</View><TabBar tab={top.tab} go={(x) => { if (top.name !== x) ctx.root(x); }} /></AppContext.Provider>;
}
function TabBar({ tab, go }: { tab: Tab; go: (t: Tab) => void }) { const t = useTheme(), { bottom } = useSafeAreaInsets(); return <View role="tablist" style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: t.line, backgroundColor: t.bg, paddingBottom: bottom }}>{TABS.map(([k, n, d]) => <Tap key={k} role="tab" on={k === tab} onPress={() => go(k)} style={{ flex: 1, height: 58, alignItems: 'center', justifyContent: 'center', gap: 2 }}><Svg width={24} height={24} viewBox="0 0 24 24" aria-hidden><Path d={d} stroke={k === tab ? t.acc : t.mut} strokeWidth={1.9} fill="none" strokeLinecap="round" strokeLinejoin="round" /></Svg><T s={12} b={600} c={k === tab ? 'acc' : 'mut'}>{n}</T></Tap>)}</View>; }
