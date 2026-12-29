import type { Bars, Source } from './indicators.ts';
export type { Bars, Source };
export type Tf = 'M5' | 'M15' | 'H1' | 'H4' | 'D' | 'W' | 'M';
export interface Spec { t: string; p: number[]; k?: string; src?: Source; v?: number } // t: 'close' | 'num' | indicator key
export type Op = 'crosses above' | 'crosses below' | 'crosses' | 'touches' | 'is above' | 'is below';
export interface Cond { a: Spec; op: Op; b: Spec; tf: Tf; f?: boolean } // f: a filter, checked but never a trigger
export type Side = 'Buy' | 'Sell' | 'Both ways' | 'Alert only';
export interface Rules {
  side: Side; pairs: string[];
  join: 'all' | 'order' | 'any'; conds: Cond[];
  exit: 'Opposite band' | 'Opposite signal' | 'Stop or target only'; sl: number; tp: number;
  watch: boolean; // keep checking filters after the trigger: end when they stop agreeing, start late if they come to agree
  parts?: { id: number; v: number }[]; mode?: 'any' | 'agree'; within?: number; // hours
}
export interface Version extends Rules { v: number; made: number }
export interface Strategy { id: number; name: string; rep: 'Every time' | 'Once' | 'At most once a day'; send: 'Phone' | 'Telegram' | 'Phone and Telegram' | 'Nowhere'; vers: Version[]; live: number | null; log: { v: number; from: number; to: number | null }[] }
export interface Step { c: Cond; e: number; ok: boolean; part?: string }
export interface Hit { s: 1 | -1 | 0; e: number; steps: Step[] } // e: close time of the candle that completed it
export interface Trade { pair: string; tf: Tf; s: 1 | -1 | 0; at: number; en: number; hit: Hit; out: number | null; x: number | null; pips: number; why: string }
export interface Miss { pair: string; tf: Tf; s: 1 | -1 | 0; e: number; steps: Step[] }
export interface Config { pairs: string[] | null; tf: Tf | null; from: number; to: number; spread: number | null; spreads?: Record<string, number>; slip: number; unseen: number; side: 'Buy' | 'Sell' } // spread null: each pair's own, in `spreads`, in pips
export interface Stats { n: number; net: number; dd: number; win: number; pf: number | null; rr: number | null; avg: number; best: number; worst: number; fq: number }
export type Load = (pair: string, tf: Tf) => Bars;
