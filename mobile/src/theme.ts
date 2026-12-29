import { createContext, useContext } from 'react';
import { Platform } from 'react-native';
const light = { bg: '#ffffff', soft: '#eef2f8', line: '#d5dde8', ink: '#0f1c30', mut: '#55647a', acc: '#2459d6', onacc: '#ffffff', up: '#0a7d58', dn: '#c4362b', hist: '#6d3fb0', histbg: '#f0eafa', livebg: '#e2f3ec', deadbg: '#fbe4e1', onhist: '#ffffff', two: '#c26a00', three: '#0f7f8c', shade: 'rgba(15,28,48,.45)' };
export type Theme = typeof light & { dark?: boolean };
const dark: Theme = { bg: '#0c1628', soft: '#1d2a40', line: '#2b3a53', ink: '#f2f5fa', mut: '#a3b1c6', acc: '#8fb2ff', onacc: '#0c1628', up: '#4fd0a0', dn: '#ff8b7e', hist: '#c9a5ff', histbg: '#2b2145', livebg: '#143329', deadbg: '#43211f', onhist: '#1a0f2e', two: '#f0a04b', three: '#5cc9d6', shade: 'rgba(0,0,0,.6)', dark: true };
export const themes = { light: light as Theme, dark };
export const ThemeContext = createContext<Theme>(light);
export const useTheme = () => useContext(ThemeContext);
/** Chosen in the app's settings and kept on this phone. Automatic follows the phone. */
export type Look = 'auto' | 'light' | 'dark';
export const LookContext = createContext<{ look: Look; setLook: (l: Look) => void }>({ look: 'auto', setLook: () => {} });
export const useLook = () => useContext(LookContext);
export const FONT = Platform.OS === 'web' ? "'Hanken Grotesk', system-ui, -apple-system, sans-serif" : undefined;
/** The colours a line on a chart can have, in order. */
export const lineColors = (t: Theme) => [t.acc, t.two, t.three, t.hist, t.up, t.dn];
export const LINE_NAMES = ['Blue', 'Orange', 'Teal', 'Purple', 'Green', 'Red'];
