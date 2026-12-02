// i18n-ignore-file: loads a binary and runs general-purpose engine primitives, nothing here is shown to anyone.
// Petto Motor Nexus 3 (NX3) — Central General-Purpose Engine
// Loads the Rust WebAssembly core (`../wasm/nx_core.wasm`) for counters, template rendering,
// safe math expressions, fast hashing, and condition checks — with automatic pure-JS fallback.
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/nx/index.js, which is what the bot loads.
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');

export const ENGINE_ID = 'NX3' as const;
export const ENGINE_NAME = 'Nexus' as const;
export const ENGINE_VERSION = 3 as const;

export const AUTOMATION_MODULES = [
  'counters',
  'autoresponder',
  'reactionTriggers',
  'giveaways',
  'codeCommands',
  'schedulers',
  'autoThreadSticky',
  'autoRoles',
] as const;

const WASM_PATH = path.join(__dirname, '..', 'wasm', 'nx_core.wasm');

interface NxWasmExports {
  memory: WebAssembly.Memory;
  nx_version(): number;
  nx_alloc(size: number): number;
  nx_dealloc(ptr: number, size: number): void;
  nx_out_ptr(): number;
  nx_out_len(): number;
  nx_format_count(value: bigint, format: number, groupSep: number, decSep: number): number;
  nx_next_goal(count: bigint, setGoal: bigint): bigint;
  nx_render_template(tplPtr: number, tplLen: number, pairsPtr: number, pairsLen: number): number;
  nx_eval_math(exprPtr: number, exprLen: number): number;
  nx_fnv1a_32(ptr: number, len: number): number;
  nx_eval_condition(op: number, aPtr: number, aLen: number, bPtr: number, bLen: number): number;
  nx_match_trigger(mode: number, contentPtr: number, contentLen: number, triggerPtr: number, triggerLen: number): number;
  nx_weighted_draw(weightsPtr: number, len: number, count: number, seedLo: number, seedHi: number): number;
  nx_next_interval_ms(nowMs: bigint, lastRunMs: bigint, intervalMs: bigint): bigint;
}

export interface NxEngineInfo {
  id: typeof ENGINE_ID;
  name: typeof ENGINE_NAME;
  runtime: 'rust-wasm' | 'js-fallback';
  version: number;
}

export type CountFormat = 'plain' | 'grouped' | 'compact';
export type ConditionOp =
  | 'eq'
  | 'neq'
  | 'eq_ci'
  | 'contains_ci'
  | 'starts_with_ci'
  | 'ends_with_ci'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';

let wasmExports: NxWasmExports | null = null;
let wasmMemory: WebAssembly.Memory | null = null;
let wasmActive = false;

try {
  if (fs.existsSync(WASM_PATH)) {
    const bytes = fs.readFileSync(WASM_PATH);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    const exp = inst.exports as unknown as Partial<NxWasmExports>;
    if (exp && typeof exp.nx_version === 'function' && exp.memory) {
      wasmExports = exp as NxWasmExports;
      wasmMemory = exp.memory;
      wasmActive = true;
    }
  }
} catch {
  wasmExports = null;
  wasmMemory = null;
  wasmActive = false;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function readWasmOut(): string {
  const exp = wasmExports!;
  const ptr = exp.nx_out_ptr();
  const len = exp.nx_out_len();
  if (!len) return '';
  return decoder.decode(new Uint8Array(wasmMemory!.buffer, ptr, len));
}

function withWasmBytes<T>(str: string | null | undefined, fn: (ptr: number, len: number) => T): T {
  const exp = wasmExports!;
  const encoded = encoder.encode(String(str ?? ''));
  const len = encoded.length;
  if (!len) return fn(0, 0);
  const ptr = exp.nx_alloc(len);
  if (!ptr) return fn(0, 0);
  try {
    new Uint8Array(wasmMemory!.buffer, ptr, len).set(encoded);
    return fn(ptr, len);
  } finally {
    exp.nx_dealloc(ptr, len);
  }
}

function withTwoWasmBytes<T>(
  strA: string | null | undefined,
  strB: string | null | undefined,
  fn: (ptrA: number, lenA: number, ptrB: number, lenB: number) => T,
): T {
  const exp = wasmExports!;
  const encA = encoder.encode(String(strA ?? ''));
  const encB = encoder.encode(String(strB ?? ''));
  const ptrA = encA.length ? exp.nx_alloc(encA.length) : 0;
  const ptrB = encB.length ? exp.nx_alloc(encB.length) : 0;
  try {
    if (ptrA) new Uint8Array(wasmMemory!.buffer, ptrA, encA.length).set(encA);
    if (ptrB) new Uint8Array(wasmMemory!.buffer, ptrB, encB.length).set(encB);
    return fn(ptrA, encA.length, ptrB, encB.length);
  } finally {
    if (ptrB) exp.nx_dealloc(ptrB, encB.length);
    if (ptrA) exp.nx_dealloc(ptrA, encA.length);
  }
}

const SEPARATORS: Record<string, { group: string; decimal: string }> = {
  en: { group: ',', decimal: '.' },
  es: { group: '.', decimal: ',' },
  'pt-BR': { group: '.', decimal: ',' },
};

const FORMAT_CODE: Record<CountFormat, number> = {
  plain: 0,
  grouped: 1,
  compact: 2,
};

const OP_CODE: Record<ConditionOp, number> = {
  eq: 0,
  neq: 1,
  eq_ci: 2,
  contains_ci: 3,
  starts_with_ci: 4,
  ends_with_ci: 5,
  gt: 6,
  gte: 7,
  lt: 8,
  lte: 9,
};

const NICE_STEPS = [
  10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000,
  1_000_000,
];

// ---- Public Nexus 3 API (WASM-accelerated with pure-JS fallback) ----

/** Formats a numeric count as `plain`, `grouped`, or `compact` with locale separators. */
export function formatCount(value: unknown, format: CountFormat | string = 'plain', lang = 'en'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value ?? '');
  const n = Math.trunc(value);
  const marks = SEPARATORS[lang] ?? SEPARATORS.en;
  const fmtCode = FORMAT_CODE[format as CountFormat] ?? 0;

  if (wasmActive && wasmExports && Number.isSafeInteger(n)) {
    wasmExports.nx_format_count(
      BigInt(n),
      fmtCode,
      marks.group.charCodeAt(0),
      marks.decimal.charCodeAt(0),
    );
    return readWasmOut();
  }

  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (format === 'grouped') {
    return sign + String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, marks.group);
  }
  if (format === 'compact' && abs >= 1000) {
    const units: Array<[number, string]> = [
      [1e9, 'B'],
      [1e6, 'M'],
      [1e3, 'k'],
    ];
    for (const [size, unit] of units) {
      if (abs < size) continue;
      const scaled = abs / size;
      const digits = scaled < 100 ? Math.floor(scaled * 10) / 10 : Math.floor(scaled);
      return `${sign}${String(digits).replace('.', marks.decimal)}${unit}`;
    }
  }
  return sign + String(abs);
}

/** Computes the next round goal for a goal counter channel. */
export function nextGoal(count: number, setGoal: number | null = null): number {
  const n = Math.max(0, Math.trunc(Number(count) || 0));
  const fixed = Math.trunc(Number(setGoal) || 0);
  if (wasmActive && wasmExports && Number.isSafeInteger(n) && Number.isSafeInteger(fixed)) {
    return Number(wasmExports.nx_next_goal(BigInt(n), BigInt(fixed)));
  }
  if (fixed > n) return fixed;
  let step = NICE_STEPS[0];
  for (const candidate of NICE_STEPS) if (candidate <= n / 4) step = candidate;
  return (Math.floor(n / step) + 1) * step;
}

/** Single-pass linear `{key}` placeholder substitution (preserves unknown tokens). */
export function renderTemplate(template: string, vars: Record<string, string | number | null | undefined>): string {
  const src = String(template ?? '');
  if (!src || !src.includes('{')) return src;
  const entries = Object.entries(vars ?? {});
  if (!entries.length) return src;

  if (wasmActive && wasmExports) {
    const packed = entries.map(([k, v]) => `${k}\x1f${v ?? ''}`).join('\x1e');
    withTwoWasmBytes(src, packed, (tp, tl, pp, pl) =>
      wasmExports!.nx_render_template(tp, tl, pp, pl),
    );
    return readWasmOut();
  }

  const lowerMap = new Map<string, string>();
  for (const [k, v] of entries) lowerMap.set(k.toLowerCase(), String(v ?? ''));
  return src.replace(/\{([^{}\n]{1,64})\}/g, (full, key: string) => {
    const hit = lowerMap.get(key.toLowerCase());
    return hit === undefined ? full : hit;
  });
}

/** Safely evaluates an arithmetic expression (`+ - * / % ^ ( )`). Returns `null` on invalid input. */
export function evalMath(expression: string): number | null {
  const src = String(expression ?? '').trim();
  if (!src || src.length > 2048) return null;
  if (wasmActive && wasmExports) {
    const res = withWasmBytes(src, (p, l) => wasmExports!.nx_eval_math(p, l));
    return Number.isFinite(res) ? res : null;
  }
  return null;
}

/** Deterministic FNV-1a 32-bit unsigned hash for fast cache keys & diff checks. */
export function fnv1a32(input: string): number {
  const src = String(input ?? '');
  if (wasmActive && wasmExports) {
    return withWasmBytes(src, (p, l) => wasmExports!.nx_fnv1a_32(p, l)) >>> 0;
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Fast general condition evaluator for custom commands, triggers, and rules. */
export function evalCondition(op: ConditionOp, a: string | number, b: string | number): boolean {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (wasmActive && wasmExports && op in OP_CODE) {
    return withTwoWasmBytes(sa, sb, (ap, al, bp, bl) =>
      wasmExports!.nx_eval_condition(OP_CODE[op], ap, al, bp, bl) === 1,
    );
  }
  switch (op) {
    case 'eq': return sa === sb;
    case 'neq': return sa !== sb;
    case 'eq_ci': return sa.toLowerCase() === sb.toLowerCase();
    case 'contains_ci': return sa.toLowerCase().includes(sb.toLowerCase());
    case 'starts_with_ci': return sa.toLowerCase().startsWith(sb.toLowerCase());
    case 'ends_with_ci': return sa.toLowerCase().endsWith(sb.toLowerCase());
    case 'gt': return Number(sa) > Number(sb);
    case 'gte': return Number(sa) >= Number(sb);
    case 'lt': return Number(sa) < Number(sb);
    case 'lte': return Number(sa) <= Number(sb);
    default: return false;
  }
}

export type TriggerMatchMode = 'contains' | 'startsWith' | 'endsWith' | 'exact';

export interface TriggerMatchResult {
  args: string;
  matched: string;
}

export interface WeightedCandidate {
  userId: string;
  weight: number;
}

const TRIGGER_MODE_CODE: Record<TriggerMatchMode, number> = {
  contains: 0,
  startsWith: 1,
  endsWith: 2,
  exact: 3,
};

/** Hot-path trigger matcher for Autoresponders & Reaction Triggers (Rust WASM ASCII fast-path + Unicode fallback). */
export function matchTrigger(
  mode: TriggerMatchMode | string,
  content: string,
  trigger: string,
): TriggerMatchResult | null {
  if (!trigger) return { args: content.trim(), matched: '' };
  const resolvedMode: TriggerMatchMode =
    mode === 'startsWith' || mode === 'endsWith' || mode === 'exact' ? mode : 'contains';

  if (wasmActive && wasmExports) {
    const idx = withTwoWasmBytes(content, trigger, (cp, cl, tp, tl) =>
      wasmExports!.nx_match_trigger(TRIGGER_MODE_CODE[resolvedMode], cp, cl, tp, tl),
    );
    if (idx === -1) return null;
    if (idx >= 0) {
      if (resolvedMode === 'startsWith') {
        return { args: content.slice(trigger.length).trim(), matched: content.slice(0, trigger.length) };
      }
      if (resolvedMode === 'endsWith') {
        return { args: content.slice(0, idx).trim(), matched: content.slice(idx) };
      }
      if (resolvedMode === 'exact') {
        return { args: '', matched: content };
      }
      return {
        args: content.slice(idx + trigger.length).trim(),
        matched: content.slice(idx, idx + trigger.length),
      };
    }
  }

  // Full Unicode fallback (when non-ASCII or WASM inactive)
  const lower = content.toLowerCase();
  const trig = trigger.toLowerCase();
  if (resolvedMode === 'startsWith') {
    if (!lower.startsWith(trig)) return null;
    return { args: content.slice(trigger.length).trim(), matched: content.slice(0, trigger.length) };
  }
  if (resolvedMode === 'endsWith') {
    if (!lower.endsWith(trig)) return null;
    const idx = content.length - trigger.length;
    return { args: content.slice(0, idx).trim(), matched: content.slice(idx) };
  }
  if (resolvedMode === 'exact') {
    return lower === trig ? { args: '', matched: content } : null;
  }
  const idx = lower.indexOf(trig);
  if (idx < 0) return null;
  return {
    args: content.slice(idx + trigger.length).trim(),
    matched: content.slice(idx, idx + trigger.length),
  };
}

/** Fair weighted random draw without replacement for Giveaways (Rust WASM SplitMix64 seeded via CSPRNG). */
export function weightedDraw(pool: readonly WeightedCandidate[], count: number): string[] {
  if (!pool.length || count <= 0) return [];

  if (wasmActive && wasmExports) {
    const len = pool.length;
    const byteLen = len * 4;
    const ptr = wasmExports.nx_alloc(byteLen);
    if (ptr) {
      try {
        const view = new DataView(wasmMemory!.buffer, ptr, byteLen);
        for (let i = 0; i < len; i++) {
          const w = Math.max(1, Math.min(0xffffffff, Math.trunc(Number(pool[i].weight) || 1)));
          view.setUint32(i * 4, w, true);
        }
        const seedBuf = crypto.randomBytes(8);
        const seedLo = seedBuf.readUInt32LE(0);
        const seedHi = seedBuf.readUInt32LE(4);
        const drawn = wasmExports.nx_weighted_draw(ptr, len, count, seedLo, seedHi);
        if (!drawn) return [];
        const outPtr = wasmExports.nx_out_ptr();
        const outView = new DataView(wasmMemory!.buffer, outPtr, drawn * 4);
        const winners: string[] = [];
        for (let i = 0; i < drawn; i++) {
          const idx = outView.getUint32(i * 4, true);
          if (idx < len) winners.push(pool[idx].userId);
        }
        return winners;
      } finally {
        wasmExports.nx_dealloc(ptr, byteLen);
      }
    }
  }

  const items = pool.map((i) => ({ userId: i.userId, weight: Math.max(1, Number(i.weight) || 1) }));
  const winners: string[] = [];
  while (items.length && winners.length < count) {
    const total = items.reduce((s, i) => s + i.weight, 0);
    let r = Math.random() * total;
    let idx = 0;
    for (; idx < items.length - 1; idx++) {
      r -= items[idx].weight;
      if (r <= 0) break;
    }
    winners.push(items.splice(idx, 1)[0].userId);
  }
  return winners;
}

/** Returns ms remaining until next scheduled run (0 if due now) for reminders, auto-messages & autoclose jobs. */
export function nextIntervalMs(nowMs: number, lastRunMs: number, intervalMs: number): number {
  if (intervalMs <= 0) return 0;
  if (wasmActive && wasmExports) {
    return Number(
      wasmExports.nx_next_interval_ms(
        BigInt(Math.trunc(nowMs)),
        BigInt(Math.trunc(lastRunMs)),
        BigInt(Math.trunc(intervalMs)),
      ),
    );
  }
  const dueAt = lastRunMs + intervalMs;
  return nowMs >= dueAt ? 0 : dueAt - nowMs;
}

export const isWasmActive = (): boolean => wasmActive;

export const engineInfo = (): NxEngineInfo => ({
  id: ENGINE_ID,
  name: ENGINE_NAME,
  runtime: wasmActive ? 'rust-wasm' : 'js-fallback',
  version: wasmActive && wasmExports ? wasmExports.nx_version() : ENGINE_VERSION,
});
