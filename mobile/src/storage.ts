import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
const web = Platform.OS === 'web';
export async function read(k: string): Promise<string | null> { try { return web ? localStorage.getItem('fx.' + k) : await SecureStore.getItemAsync('fx.' + k); } catch { return null; } }
export async function write(k: string, v: string | null) { try { if (web) { if (v == null) localStorage.removeItem('fx.' + k); else localStorage.setItem('fx.' + k, v); } else if (v == null) await SecureStore.deleteItemAsync('fx.' + k); else await SecureStore.setItemAsync('fx.' + k, v); } catch { /* private browsing: ask again next time */ } }
