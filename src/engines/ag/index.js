"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.engineInfo = exports.isWasmActive = exports.ENGINE_ID = void 0;
exports.findBannedWord = findBannedWord;
exports.isExcessiveCaps = isExcessiveCaps;
exports.hasMassMentions = hasMassMentions;
exports.hasUnauthorizedInvite = hasUnauthorizedInvite;
exports.isTooLong = isTooLong;
exports.similarityPct = similarityPct;
exports.isRepeatFlood = isRepeatFlood;
exports.recordStrike = recordStrike;
// i18n-ignore-file: loads a binary and runs low-level message checks, nothing here is shown to anyone.
// Petto Motor AG1 — Guaranteed Auto-Moderation Engine
// Loads the Rust WebAssembly core (`../wasm/ag_core.wasm`) for hot-path message scanning
// with automatic pure-JS fallback so it never fails in any environment (Discloud, Workers, local).
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/ag/index.js, which is what the bot loads.
const fs = require('node:fs');
const path = require('node:path');
exports.ENGINE_ID = 'AG1';
const WASM_PATH = path.join(__dirname, '..', 'wasm', 'ag_core.wasm');
let wasmExports = null;
let wasmMemory = null;
let wasmActive = false;
try {
    if (fs.existsSync(WASM_PATH)) {
        const bytes = fs.readFileSync(WASM_PATH);
        const mod = new WebAssembly.Module(bytes);
        const inst = new WebAssembly.Instance(mod, {});
        const exp = inst.exports;
        if (exp && typeof exp.ag_version === 'function' && exp.memory) {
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
const encoder = new TextEncoder();
function withWasmBytes(str, fn) {
    const exp = wasmExports;
    const encoded = encoder.encode(String(str ?? ''));
    const len = encoded.length;
    if (!len)
        return fn(0, 0);
    const ptr = exp.ag_alloc(len);
    if (!ptr)
        return fn(0, 0);
    try {
        new Uint8Array(wasmMemory.buffer, ptr, len).set(encoded);
        return fn(ptr, len);
    }
    finally {
        exp.ag_dealloc(ptr, len);
    }
}
function withTwoWasmBytes(strA, strB, fn) {
    const exp = wasmExports;
    const encA = encoder.encode(String(strA ?? ''));
    const encB = encoder.encode(String(strB ?? ''));
    const ptrA = encA.length ? exp.ag_alloc(encA.length) : 0;
    const ptrB = encB.length ? exp.ag_alloc(encB.length) : 0;
    try {
        if (ptrA)
            new Uint8Array(wasmMemory.buffer, ptrA, encA.length).set(encA);
        if (ptrB)
            new Uint8Array(wasmMemory.buffer, ptrB, encB.length).set(encB);
        return fn(ptrA, encA.length, ptrB, encB.length);
    }
    finally {
        if (ptrB)
            exp.ag_dealloc(ptrB, encB.length);
        if (ptrA)
            exp.ag_dealloc(ptrA, encA.length);
    }
}
// ---- Pure JS fallbacks (used only if ag_core.wasm is unavailable) ----
function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function findBannedWordJs(content, bannedWords) {
    for (const word of bannedWords ?? []) {
        const re = new RegExp(`\\b${escapeRegExp(word)}\\b`, 'i');
        if (re.test(content))
            return word;
    }
    return null;
}
function isExcessiveCapsJs(content, { minLength = 12, threshold = 0.7 } = {}) {
    const letters = content.replace(/[^a-zA-Z]/g, '');
    if (letters.length < minLength)
        return false;
    const upper = letters.replace(/[^A-Z]/g, '').length;
    return upper / letters.length >= threshold;
}
const INVITE_RE = /discord(?:app)?\.(?:gg|com\/invite)\/([a-zA-Z0-9-]+)/gi;
function hasUnauthorizedInviteJs(content, allowedCodes) {
    const matches = [...content.matchAll(INVITE_RE)];
    if (!matches.length)
        return false;
    const allowed = new Set((allowedCodes ?? []).map((c) => c.toLowerCase()));
    return matches.some((m) => !allowed.has(m[1].toLowerCase()));
}
function isTooLongJs(content, { maxLength = 0, maxLines = 0 } = {}) {
    if (maxLength > 0 && content.length > maxLength)
        return 'length';
    if (maxLines > 0 && content.split('\n').length > maxLines)
        return 'lines';
    return null;
}
// ---- Public AG1 API (WASM-accelerated with zero-crash fallback) ----
/** Whole-word, case-insensitive match against the guild's banned word list. */
function findBannedWord(content, bannedWords) {
    const list = Array.isArray(bannedWords) ? bannedWords : [];
    if (!content || !list.length)
        return null;
    if (wasmActive && wasmExports) {
        const joined = list.join('\n');
        const idx = withTwoWasmBytes(content, joined, (mp, ml, wp, wl) => wasmExports.ag_find_banned_word(mp, ml, wp, wl));
        return idx >= 0 && idx < list.length ? list[idx] : null;
    }
    return findBannedWordJs(content, list);
}
/** True if a message (long enough to be meaningful) is mostly uppercase letters. */
function isExcessiveCaps(content, { minLength = 12, threshold = 0.7 } = {}) {
    if (!content)
        return false;
    if (wasmActive && wasmExports) {
        const pct = Math.round(threshold * 100);
        return withWasmBytes(content, (mp, ml) => wasmExports.ag_check_caps(mp, ml, minLength, pct) === 1);
    }
    return isExcessiveCapsJs(content, { minLength, threshold });
}
/** True if the message mentions too many users/roles/@everyone. */
function hasMassMentions(message, maxMentions) {
    const count = message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 1 : 0);
    return count > maxMentions;
}
/** True if the message contains a discord.gg/discord.com invite whose code isn't on the allow-list. */
function hasUnauthorizedInvite(content, allowedCodes) {
    if (!content)
        return false;
    if (wasmActive && wasmExports) {
        const joined = Array.isArray(allowedCodes) ? allowedCodes.join('\n') : '';
        return withTwoWasmBytes(content, joined, (mp, ml, ap, al) => wasmExports.ag_has_unauthorized_invite(mp, ml, ap, al) === 1);
    }
    return hasUnauthorizedInviteJs(content, allowedCodes);
}
/** True when the message is longer than the limit in characters or in lines (0 turns each limit off). */
function isTooLong(content, { maxLength = 0, maxLines = 0 } = {}) {
    if (!content || (!maxLength && !maxLines))
        return null;
    if (wasmActive && wasmExports) {
        const code = withWasmBytes(content, (mp, ml) => wasmExports.ag_check_length(mp, ml, maxLength || 0, maxLines || 0));
        return code === 1 ? 'length' : code === 2 ? 'lines' : null;
    }
    return isTooLongJs(content, { maxLength, maxLines });
}
/** Similarity score (0..100) between two messages for near-duplicate flood detection. */
function similarityPct(a, b) {
    if (wasmActive && wasmExports) {
        return withTwoWasmBytes(a, b, (ap, al, bp, bl) => wasmExports.ag_similarity_pct(ap, al, bp, bl));
    }
    return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase() ? 100 : 0;
}
const RECENT_WINDOW_MS = 10_000;
const REPEAT_THRESHOLD = 3;
const recentByUser = new Map();
/** True once a user has posted the same (or >=92% similar) content REPEAT_THRESHOLD+ times within the window. */
function isRepeatFlood(guildId, userId, content, { threshold = REPEAT_THRESHOLD, windowMs = RECENT_WINDOW_MS } = {}) {
    const key = `${guildId}:${userId}`;
    const now = Date.now();
    const history = (recentByUser.get(key) ?? []).filter((m) => now - m.ts < Math.max(windowMs, RECENT_WINDOW_MS));
    history.push({ content, ts: now });
    recentByUser.set(key, history);
    return history.filter((m) => now - m.ts < windowMs && (m.content === content || (content.length >= 10 && similarityPct(m.content, content) >= 92))).length >= threshold;
}
const strikesByUser = new Map();
/** Counts a hit and answers true when the member just reached the limit (the count starts over). */
function recordStrike(guildId, userId, { limit, windowMinutes }, now = Date.now()) {
    if (!limit || limit < 1)
        return false;
    const key = `${guildId}:${userId}`;
    const recent = (strikesByUser.get(key) ?? []).filter((ts) => now - ts < windowMinutes * 60_000);
    recent.push(now);
    if (recent.length >= limit) {
        strikesByUser.delete(key);
        return true;
    }
    strikesByUser.set(key, recent);
    return false;
}
const isWasmActive = () => wasmActive;
exports.isWasmActive = isWasmActive;
const engineInfo = () => ({
    id: exports.ENGINE_ID,
    runtime: wasmActive ? 'rust-wasm' : 'js-fallback',
    version: wasmActive && wasmExports ? wasmExports.ag_version() : 1,
});
exports.engineInfo = engineInfo;
