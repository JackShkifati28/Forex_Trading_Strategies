import { useState } from 'react';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Btn, H1, Input, Mut, T } from '../ui';
import { useTheme } from '../theme';
import { remote, type Client } from '../api';
import { write } from '../storage';
/** First start: connect to your server, or look around on made-up prices. */
export function Connect({ onReady, onDemo, message }: { onReady: (c: Client) => void; onDemo: () => void; message?: string }) {
  const t = useTheme(), { top } = useSafeAreaInsets(), web = Platform.OS === 'web', [url, setUrl] = useState(''), [code, setCode] = useState(''), [err, setErr] = useState(message || ''), [busy, setBusy] = useState(false);
  const join = async () => { setErr(''); const base = web ? '' : url.trim().replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'https://'); if (!web && !/^https:\/\/|^http:\/\/(localhost|127\.|10\.|192\.168\.)/.test(base)) { setErr('Use an address that starts with https://'); return; } setBusy(true); try { const c = remote(base, code.trim()); await c.call('state'); await write('url', base); await write('code', code.trim()); onReady(c); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return <View style={{ flex: 1, backgroundColor: t.bg, paddingHorizontal: 20, paddingTop: top + 60, gap: 14 }}><H1>Forex Alerts</H1><T>Your strategies, watched for you. Connect to your server to begin.</T>{web ? null : <Input label="Server address" value={url} onChangeText={setUrl} placeholder="https://" autoCapitalize="none" autoCorrect={false} inputMode="url" />}<Input label="Access code" value={code} onChangeText={setCode} secureTextEntry autoCapitalize="none" autoCorrect={false} onSubmitEditing={join} />{err ? <T c="dn" b={600}>{err}</T> : null}<Btn kind="fill" busy={busy} disabled={!code.trim()} onPress={join}>Connect</Btn><Btn tone="ink" onPress={onDemo}>Look around with sample prices</Btn><Mut>The access code is the one you set on your server. It is kept on this phone only.</Mut></View>;
}
