// i18n-ignore-file: loads a binary and runs economy math primitives, nothing here is shown to anyone.
// Petto Motor Nexus Economy 1 (NE1) — Dedicated Economy Engine
// Loads the Rust WebAssembly core (`../wasm/ne_core.wasm`) for taxes, coupon discounts,
// Ceramos conversion, payout rolls, inflation caps, and currency formatting — with pure-JS fallback.
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/ne/index.js, which is what the bot loads.
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');

export const ENGINE_ID = 'NE1' as const;
export const ENGINE_NAME = 'Nexus Economy' as const;
export const ENGINE_VERSION = 1 as const;

const WASM_PATH = path.join(__dirname, '..', 'wasm', 'ne_core.wasm');

interface NeWasmExports {
  memory: WebAssembly.Memory;
  ne_version(): number;
  ne_out_ptr(): number;
  ne_out_len(): number;
  ne_tax_fee(amount: bigint, taxPct: number): bigint;
  ne_apply_tax(amount: bigint, taxPct: number): bigint;
  ne_apply_discount(price: bigint, discountPct: number): bigint;
  ne_convert_to_ceramos(wallet: bigint, coinsPerCeramo: bigint): bigint;
  ne_convert_remainder(wallet: bigint, coinsPerCeramo: bigint): bigint;
  ne_cap_earning(earnedSoFar: bigint, incoming: bigint, maxLimit: bigint): bigint;
  ne_roll_payout(
    min: bigint,
    max: bigint,
    successChance: number,
    loseMin: bigint,
    loseMax: bigint,
    seedLo: number,
    seedHi: number,
  ): bigint;
  ne_format_currency(amount: bigint, groupSep: number): number;
  ne_pick_index(count: number, seedLo: number, seedHi: number): number;
  ne_roll_robbery(
    robberWallet: bigint,
    targetWallet: bigint,
    baseSuccessPct: number,
    minSteal: bigint,
    maxSteal: bigint,
    fineMin: bigint,
    fineMax: bigint,
    seedLo: number,
    seedHi: number,
  ): bigint;
}

export interface NeEngineInfo {
  id: typeof ENGINE_ID;
  name: typeof ENGINE_NAME;
  runtime: 'rust-wasm' | 'js-fallback';
  version: number;
}

let wasmExports: NeWasmExports | null = null;
let wasmMemory: WebAssembly.Memory | null = null;
let wasmActive = false;

try {
  if (fs.existsSync(WASM_PATH)) {
    const bytes = fs.readFileSync(WASM_PATH);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    const exp = inst.exports as unknown as Partial<NeWasmExports>;
    if (exp && typeof exp.ne_version === 'function' && exp.memory) {
      wasmExports = exp as NeWasmExports;
      wasmMemory = exp.memory;
      wasmActive = true;
    }
  }
} catch {
  wasmExports = null;
  wasmMemory = null;
  wasmActive = false;
}

const decoder = new TextDecoder();

function readWasmOut(): string {
  const exp = wasmExports!;
  const ptr = exp.ne_out_ptr();
  const len = exp.ne_out_len();
  if (!len) return '';
  return decoder.decode(new Uint8Array(wasmMemory!.buffer, ptr, len));
}

const toSafeInt = (n: number) => Math.trunc(Number.isFinite(n) ? n : 0);

/** Computes the integer tax fee (floored) for a deposit, withdrawal, or transfer. */
export function taxFee(amount: number, taxPct: number): number {
  const a = toSafeInt(amount);
  const pct = Math.max(0, Math.min(100, toSafeInt(taxPct)));
  if (a <= 0 || pct === 0) return 0;
  if (wasmActive && wasmExports) {
    return Number(wasmExports.ne_tax_fee(BigInt(a), pct));
  }
  return Math.floor((a * pct) / 100);
}

/** Returns net amount after subtracting tax percentage. */
export function applyTax(amount: number, taxPct: number): number {
  const a = toSafeInt(amount);
  const pct = Math.max(0, Math.min(100, toSafeInt(taxPct)));
  if (a <= 0) return 0;
  if (wasmActive && wasmExports) {
    return Number(wasmExports.ne_apply_tax(BigInt(a), pct));
  }
  return Math.max(0, a - Math.floor((a * pct) / 100));
}

/** Applies a percentage coupon discount (0..90%) to a shop item price (min 1 coin). */
export function applyDiscount(price: number, discountPct: number): number {
  const p = toSafeInt(price);
  const pct = Math.max(0, Math.min(90, toSafeInt(discountPct)));
  if (p <= 1 || pct === 0) return Math.max(0, p);
  if (wasmActive && wasmExports) {
    return Number(wasmExports.ne_apply_discount(BigInt(p), pct));
  }
  return Math.max(1, p - Math.floor((p * pct) / 100));
}

/** Converts wallet coins to whole global Ceramos and returns `{ ceramos, remainder }`. */
export function convertToCeramos(wallet: number, coinsPerCeramo: number): { ceramos: number; remainder: number } {
  const w = Math.max(0, toSafeInt(wallet));
  const rate = Math.max(5_000, toSafeInt(coinsPerCeramo));
  if (wasmActive && wasmExports) {
    return {
      ceramos: Number(wasmExports.ne_convert_to_ceramos(BigInt(w), BigInt(rate))),
      remainder: Number(wasmExports.ne_convert_remainder(BigInt(w), BigInt(rate))),
    };
  }
  return { ceramos: Math.floor(w / rate), remainder: w % rate };
}

/** Caps incoming earnings against the guild's per-period inflation limit (0 = unlimited). */
export function capEarning(earnedSoFar: number, incoming: number, maxLimit: number): number {
  const e = Math.max(0, toSafeInt(earnedSoFar));
  const inc = toSafeInt(incoming);
  const lim = toSafeInt(maxLimit);
  if (inc <= 0) return 0;
  if (lim <= 0) return inc;
  if (wasmActive && wasmExports) {
    return Number(wasmExports.ne_cap_earning(BigInt(e), BigInt(inc), BigInt(lim)));
  }
  return Math.max(0, Math.min(inc, lim - e));
}

/** Fair CSPRNG-seeded payout/failure roll for rewards, passive activity, and drops. */
export function rollPayout(
  min: number,
  max: number,
  successChance = 100,
  loseMin = 0,
  loseMax = 0,
): number {
  const lo = Math.max(0, toSafeInt(min));
  const hi = Math.max(lo, toSafeInt(max));
  const chance = Math.max(0, Math.min(100, toSafeInt(successChance)));
  const llo = Math.max(0, toSafeInt(loseMin));
  const lhi = Math.max(llo, toSafeInt(loseMax));

  if (wasmActive && wasmExports) {
    const seed = crypto.randomBytes(8);
    return Number(
      wasmExports.ne_roll_payout(
        BigInt(lo),
        BigInt(hi),
        chance,
        BigInt(llo),
        BigInt(lhi),
        seed.readUInt32LE(0),
        seed.readUInt32LE(4),
      ),
    );
  }
  const ok = chance >= 100 || (chance > 0 && Math.random() * 100 < chance);
  if (ok) return lo + Math.floor(Math.random() * (hi - lo + 1));
  if (llo === 0 && lhi === 0) return 0;
  return -(llo + Math.floor(Math.random() * (lhi - llo + 1)));
}

/** Formats an integer currency amount with thousands separators. */
export function formatCurrency(amount: number, lang = 'en'): string {
  const n = toSafeInt(amount);
  const sep = lang === 'es' || lang === 'pt-BR' ? '.' : ',';
  if (wasmActive && wasmExports && Number.isSafeInteger(n)) {
    wasmExports.ne_format_currency(BigInt(n), sep.charCodeAt(0));
    return readWasmOut();
  }
  const sign = n < 0 ? '-' : '';
  return sign + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/** Fair CSPRNG-seeded index picker in `[0, count)` for UnbelievaBoat-style random reply pools. */
export function pickIndex(count: number): number {
  const n = Math.max(0, toSafeInt(count));
  if (n <= 1) return 0;
  if (wasmActive && wasmExports) {
    const seed = crypto.randomBytes(8);
    return wasmExports.ne_pick_index(n, seed.readUInt32LE(0), seed.readUInt32LE(4));
  }
  return Math.floor(Math.random() * n);
}

/** UnbelievaBoat-style dynamic robbery roll (returns positive stolen coins or negative fine). */
export function rollRobbery(
  robberWallet: number,
  targetWallet: number,
  baseSuccessPct: number,
  minSteal: number,
  maxSteal: number,
  fineMin: number,
  fineMax: number,
): number {
  const rw = Math.max(0, toSafeInt(robberWallet));
  const tw = Math.max(0, toSafeInt(targetWallet));
  const base = Math.max(0, Math.min(100, toSafeInt(baseSuccessPct)));
  const sMin = Math.max(0, toSafeInt(minSteal));
  const sMax = Math.max(sMin, toSafeInt(maxSteal));
  const fMin = Math.max(0, toSafeInt(fineMin));
  const fMax = Math.max(fMin, toSafeInt(fineMax));

  if (wasmActive && wasmExports) {
    const seed = crypto.randomBytes(8);
    return Number(
      wasmExports.ne_roll_robbery(
        BigInt(rw),
        BigInt(tw),
        base,
        BigInt(sMin),
        BigInt(sMax),
        BigInt(fMin),
        BigInt(fMax),
        seed.readUInt32LE(0),
        seed.readUInt32LE(4),
      ),
    );
  }
  const ratio = rw + tw > 0 ? Math.floor((tw * 100) / (rw + tw)) : base;
  const pct = Math.max(10, Math.min(90, Math.floor((base + ratio) / 2)));
  if (Math.random() * 100 < pct) {
    const cap = Math.min(sMax, tw);
    const lo = Math.min(sMin, cap);
    return lo + Math.floor(Math.random() * (cap - lo + 1));
  }
  return fMax === 0 ? 0 : -(fMin + Math.floor(Math.random() * (fMax - fMin + 1)));
}

export const isWasmActive = (): boolean => wasmActive;

export const engineInfo = (): NeEngineInfo => ({
  id: ENGINE_ID,
  name: ENGINE_NAME,
  runtime: wasmActive ? 'rust-wasm' : 'js-fallback',
  version: wasmActive && wasmExports ? wasmExports.ne_version() : ENGINE_VERSION,
});
