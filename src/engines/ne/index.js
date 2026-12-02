"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.engineInfo = exports.isWasmActive = exports.ENGINE_VERSION = exports.ENGINE_NAME = exports.ENGINE_ID = void 0;
exports.taxFee = taxFee;
exports.applyTax = applyTax;
exports.applyDiscount = applyDiscount;
exports.convertToCeramos = convertToCeramos;
exports.capEarning = capEarning;
exports.rollPayout = rollPayout;
exports.formatCurrency = formatCurrency;
exports.pickIndex = pickIndex;
exports.rollRobbery = rollRobbery;
// i18n-ignore-file: loads a binary and runs economy math primitives, nothing here is shown to anyone.
// Petto Motor Nexus Economy 1 (NE1) — Dedicated Economy Engine
// Loads the Rust WebAssembly core (`../wasm/ne_core.wasm`) for taxes, coupon discounts,
// Ceramos conversion, payout rolls, inflation caps, and currency formatting — with pure-JS fallback.
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/ne/index.js, which is what the bot loads.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
exports.ENGINE_ID = 'NE1';
exports.ENGINE_NAME = 'Nexus Economy';
exports.ENGINE_VERSION = 1;
const WASM_PATH = path.join(__dirname, '..', 'wasm', 'ne_core.wasm');
let wasmExports = null;
let wasmMemory = null;
let wasmActive = false;
try {
    if (fs.existsSync(WASM_PATH)) {
        const bytes = fs.readFileSync(WASM_PATH);
        const mod = new WebAssembly.Module(bytes);
        const inst = new WebAssembly.Instance(mod, {});
        const exp = inst.exports;
        if (exp && typeof exp.ne_version === 'function' && exp.memory) {
            wasmExports = exp;
            wasmMemory = exp.memory;
            wasmActive = true;
        }
    }
}
catch {
    wasmExports = null;
    wasmMemory = null;
    wasmActive = false;
}
const decoder = new TextDecoder();
function readWasmOut() {
    const exp = wasmExports;
    const ptr = exp.ne_out_ptr();
    const len = exp.ne_out_len();
    if (!len)
        return '';
    return decoder.decode(new Uint8Array(wasmMemory.buffer, ptr, len));
}
const toSafeInt = (n) => Math.trunc(Number.isFinite(n) ? n : 0);
/** Computes the integer tax fee (floored) for a deposit, withdrawal, or transfer. */
function taxFee(amount, taxPct) {
    const a = toSafeInt(amount);
    const pct = Math.max(0, Math.min(100, toSafeInt(taxPct)));
    if (a <= 0 || pct === 0)
        return 0;
    if (wasmActive && wasmExports) {
        return Number(wasmExports.ne_tax_fee(BigInt(a), pct));
    }
    return Math.floor((a * pct) / 100);
}
/** Returns net amount after subtracting tax percentage. */
function applyTax(amount, taxPct) {
    const a = toSafeInt(amount);
    const pct = Math.max(0, Math.min(100, toSafeInt(taxPct)));
    if (a <= 0)
        return 0;
    if (wasmActive && wasmExports) {
        return Number(wasmExports.ne_apply_tax(BigInt(a), pct));
    }
    return Math.max(0, a - Math.floor((a * pct) / 100));
}
/** Applies a percentage coupon discount (0..90%) to a shop item price (min 1 coin). */
function applyDiscount(price, discountPct) {
    const p = toSafeInt(price);
    const pct = Math.max(0, Math.min(90, toSafeInt(discountPct)));
    if (p <= 1 || pct === 0)
        return Math.max(0, p);
    if (wasmActive && wasmExports) {
        return Number(wasmExports.ne_apply_discount(BigInt(p), pct));
    }
    return Math.max(1, p - Math.floor((p * pct) / 100));
}
/** Converts wallet coins to whole global Ceramos and returns `{ ceramos, remainder }`. */
function convertToCeramos(wallet, coinsPerCeramo) {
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
function capEarning(earnedSoFar, incoming, maxLimit) {
    const e = Math.max(0, toSafeInt(earnedSoFar));
    const inc = toSafeInt(incoming);
    const lim = toSafeInt(maxLimit);
    if (inc <= 0)
        return 0;
    if (lim <= 0)
        return inc;
    if (wasmActive && wasmExports) {
        return Number(wasmExports.ne_cap_earning(BigInt(e), BigInt(inc), BigInt(lim)));
    }
    return Math.max(0, Math.min(inc, lim - e));
}
/** Fair CSPRNG-seeded payout/failure roll for rewards, passive activity, and drops. */
function rollPayout(min, max, successChance = 100, loseMin = 0, loseMax = 0) {
    const lo = Math.max(0, toSafeInt(min));
    const hi = Math.max(lo, toSafeInt(max));
    const chance = Math.max(0, Math.min(100, toSafeInt(successChance)));
    const llo = Math.max(0, toSafeInt(loseMin));
    const lhi = Math.max(llo, toSafeInt(loseMax));
    if (wasmActive && wasmExports) {
        const seed = crypto.randomBytes(8);
        return Number(wasmExports.ne_roll_payout(BigInt(lo), BigInt(hi), chance, BigInt(llo), BigInt(lhi), seed.readUInt32LE(0), seed.readUInt32LE(4)));
    }
    const ok = chance >= 100 || (chance > 0 && Math.random() * 100 < chance);
    if (ok)
        return lo + Math.floor(Math.random() * (hi - lo + 1));
    if (llo === 0 && lhi === 0)
        return 0;
    return -(llo + Math.floor(Math.random() * (lhi - llo + 1)));
}
/** Formats an integer currency amount with thousands separators. */
function formatCurrency(amount, lang = 'en') {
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
function pickIndex(count) {
    const n = Math.max(0, toSafeInt(count));
    if (n <= 1)
        return 0;
    if (wasmActive && wasmExports) {
        const seed = crypto.randomBytes(8);
        return wasmExports.ne_pick_index(n, seed.readUInt32LE(0), seed.readUInt32LE(4));
    }
    return Math.floor(Math.random() * n);
}
/** UnbelievaBoat-style dynamic robbery roll (returns positive stolen coins or negative fine). */
function rollRobbery(robberWallet, targetWallet, baseSuccessPct, minSteal, maxSteal, fineMin, fineMax) {
    const rw = Math.max(0, toSafeInt(robberWallet));
    const tw = Math.max(0, toSafeInt(targetWallet));
    const base = Math.max(0, Math.min(100, toSafeInt(baseSuccessPct)));
    const sMin = Math.max(0, toSafeInt(minSteal));
    const sMax = Math.max(sMin, toSafeInt(maxSteal));
    const fMin = Math.max(0, toSafeInt(fineMin));
    const fMax = Math.max(fMin, toSafeInt(fineMax));
    if (wasmActive && wasmExports) {
        const seed = crypto.randomBytes(8);
        return Number(wasmExports.ne_roll_robbery(BigInt(rw), BigInt(tw), base, BigInt(sMin), BigInt(sMax), BigInt(fMin), BigInt(fMax), seed.readUInt32LE(0), seed.readUInt32LE(4)));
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
const isWasmActive = () => wasmActive;
exports.isWasmActive = isWasmActive;
const engineInfo = () => ({
    id: exports.ENGINE_ID,
    name: exports.ENGINE_NAME,
    runtime: wasmActive ? 'rust-wasm' : 'js-fallback',
    version: wasmActive && wasmExports ? wasmExports.ne_version() : exports.ENGINE_VERSION,
});
exports.engineInfo = engineInfo;
