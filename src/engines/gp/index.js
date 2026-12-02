"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.engineInfo = exports.isWasmActive = exports.gdEmoji = exports.gdDiffEmojiObj = exports.gdDiffEmoji = exports.ENGINE_VERSION = exports.ENGINE_NAME = exports.ENGINE_ID = void 0;
exports.applyMultiplyTint = applyMultiplyTint;
exports.findCropBounds = findCropBounds;
exports.rankEmoji = rankEmoji;
exports.resolveGlowColor = resolveGlowColor;
exports.compareHardest = compareHardest;
exports.fetchGDProfile = fetchGDProfile;
exports.searchGDLevels = searchGDLevels;
exports.fetchDWE = fetchDWE;
exports.fetchTopLeaderboard = fetchTopLeaderboard;
exports.fetchAccountCommentsPage = fetchAccountCommentsPage;
exports.fetchAccountComments = fetchAccountComments;
exports.fetchLevelCommentsPage = fetchLevelCommentsPage;
exports.fetchLevelComments = fetchLevelComments;
exports.fetchLatestRated = fetchLatestRated;
exports.fetchGDLists = fetchGDLists;
exports.fetchGDLeaderboard = fetchGDLeaderboard;
exports.fetchAREDLRank = fetchAREDLRank;
exports.fetchThumbUrl = fetchThumbUrl;
exports.buildDiffIconUrl = buildDiffIconUrl;
exports.renderIcon = renderIcon;
exports.renderThumbIconBuffer = renderThumbIconBuffer;
exports.renderProfileIcons = renderProfileIcons;
exports.renderIconKitBuffer = renderIconKitBuffer;
exports.renderLevelBannerBuffer = renderLevelBannerBuffer;
exports.renderDetailedStatsBuffer = renderDetailedStatsBuffer;
// i18n-ignore-file: Geometry Petto 1 (GP1) engine — loads gp_core.wasm and handles GD APIs & UHD icon rendering.
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/gp/index.js, which is what the bot loads.
const fs = require('node:fs');
const path = require('node:path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { gdDiffEmoji, gdDiffEmojiObj, gdEmoji, gdRankEmoji } = require('./emojis');
exports.gdDiffEmoji = gdDiffEmoji;
exports.gdDiffEmojiObj = gdDiffEmojiObj;
exports.gdEmoji = gdEmoji;
const { registerCardFonts, canvasFont } = require('../../imgutils/cardFonts');
exports.ENGINE_ID = 'GP1';
exports.ENGINE_NAME = 'Geometry Petto';
exports.ENGINE_VERSION = 1;
const WASM_PATH = path.join(__dirname, '..', 'wasm', 'gp_core.wasm');
let wasmExports = null;
let wasmMemory = null;
let wasmActive = false;
try {
    if (fs.existsSync(WASM_PATH)) {
        const bytes = fs.readFileSync(WASM_PATH);
        const mod = new WebAssembly.Module(bytes);
        const inst = new WebAssembly.Instance(mod, {});
        const exp = inst.exports;
        if (exp && typeof exp.gp_version === 'function' && exp.memory) {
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
// ─── WASM-Accelerated Pixel & Logic Primitives ───────────────────────────────
/** In-place RGBA multiply tint (accelerated in Rust WASM). */
function applyMultiplyTint(rgba, color) {
    const len = rgba.length;
    if (len < 4)
        return;
    if (wasmActive && wasmExports) {
        const ptr = wasmExports.gp_alloc(len);
        if (ptr) {
            try {
                new Uint8Array(wasmMemory.buffer, ptr, len).set(rgba);
                wasmExports.gp_multiply_tint(ptr, len, color.r, color.g, color.b);
                rgba.set(new Uint8Array(wasmMemory.buffer, ptr, len));
                return;
            }
            finally {
                wasmExports.gp_dealloc(ptr, len);
            }
        }
    }
    const { r, g, b } = color;
    for (let i = 0; i < len; i += 4) {
        if (rgba[i + 3] < 10)
            continue;
        rgba[i] = Math.round((rgba[i] * r) / 255);
        rgba[i + 1] = Math.round((rgba[i + 1] * g) / 255);
        rgba[i + 2] = Math.round((rgba[i + 2] * b) / 255);
    }
}
/** Tight alpha bounding-box scan (accelerated in Rust WASM). */
function findCropBounds(rgba, width, height, alphaThresh = 10, padding = 1) {
    const len = rgba.length;
    if (!width || !height || len < width * height * 4)
        return null;
    if (wasmActive && wasmExports) {
        const ptr = wasmExports.gp_alloc(len);
        if (ptr) {
            try {
                new Uint8Array(wasmMemory.buffer, ptr, len).set(rgba);
                const found = wasmExports.gp_crop_bounds(ptr, width, height, alphaThresh, padding);
                if (!found)
                    return null;
                const outPtr = wasmExports.gp_bounds_ptr();
                const view = new DataView(wasmMemory.buffer, outPtr, 16);
                return {
                    x: view.getUint32(0, true),
                    y: view.getUint32(4, true),
                    w: view.getUint32(8, true),
                    h: view.getUint32(12, true),
                };
            }
            finally {
                wasmExports.gp_dealloc(ptr, len);
            }
        }
    }
    let x0 = width, x1 = 0, y0 = height, y1 = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (rgba[(y * width + x) * 4 + 3] > alphaThresh) {
                if (x < x0)
                    x0 = x;
                if (x > x1)
                    x1 = x;
                if (y < y0)
                    y0 = y;
                if (y > y1)
                    y1 = y;
            }
        }
    }
    if (x0 > x1)
        return null;
    const rx0 = Math.max(0, x0 - padding);
    const ry0 = Math.max(0, y0 - padding);
    const rx1 = Math.min(width - 1, x1 + padding);
    const ry1 = Math.min(height - 1, y1 + padding);
    return { x: rx0, y: ry0, w: rx1 - rx0 + 1, h: ry1 - ry0 + 1 };
}
/** Resolves GD rank trophy emoji via GP1 Rust WASM. */
function rankEmoji(rank) {
    const r = Math.max(0, Math.trunc(Number(rank) || 0));
    if (!r)
        return gdEmoji('unranked');
    const tier = wasmActive && wasmExports ? wasmExports.gp_rank_tier(r) : (r === 1 ? 0 : r <= 10 ? 1 : r <= 50 ? 2 : r <= 100 ? 3 : r <= 200 ? 4 : r <= 500 ? 5 : r <= 1000 ? 6 : r <= 5000 ? 7 : r <= 10000 ? 8 : r <= 50000 ? 9 : 10);
    return tier === 255 ? gdEmoji('unranked') : gdRankEmoji(tier);
}
/** Resolves GD glow color (col2 unless near-black, else col1). */
function resolveGlowColor(col1, col2) {
    if (wasmActive && wasmExports) {
        const packed = wasmExports.gp_glow_color(col1.r, col1.g, col1.b, col2.r, col2.g, col2.b);
        return { r: (packed >> 16) & 0xff, g: (packed >> 8) & 0xff, b: packed & 0xff };
    }
    return col2.r < 8 && col2.g < 8 && col2.b < 8 ? col1 : col2;
}
const DIFF_ORDER = {
    'Extreme Demon': 5,
    'Insane Demon': 4,
    'Hard Demon': 3,
    'Medium Demon': 2,
    'Easy Demon': 1,
};
/** Hardest List comparator powered by GP1 Rust WASM. */
function compareHardest(a, b) {
    const dA = DIFF_ORDER[a.difficulty ?? ''] ?? 0;
    const dB = DIFF_ORDER[b.difficulty ?? ''] ?? 0;
    const rA = a.aredl_rank != null && Number(a.aredl_rank) > 0 ? Math.trunc(Number(a.aredl_rank)) : 0;
    const rB = b.aredl_rank != null && Number(b.aredl_rank) > 0 ? Math.trunc(Number(b.aredl_rank)) : 0;
    const idA = Math.max(0, Math.trunc(Number(a.level_id) || 0));
    const idB = Math.max(0, Math.trunc(Number(b.level_id) || 0));
    if (wasmActive && wasmExports) {
        return wasmExports.gp_hardest_compare(dA, rA, BigInt(idA), dB, rB, BigInt(idB));
    }
    if (dB !== dA)
        return dB - dA;
    if (dA === 5 && (rA || rB)) {
        if (rA && rB)
            return rA - rB;
        return rA ? -1 : 1;
    }
    return idA - idB;
}
// ─── GD Direct API Connections (Boomlings, AREDL v2, Prevter, Diff-Faces, gdicon) ──
const BOOMLINGS_OFFICIAL = 'https://www.boomlings.com/database';
const BOOMLINGS_SECRET = 'Wmfd2893gb7';
const BOOMLINGS_CACHE_MAX = 300;
const boomlingsCache = new Map();
let directBlockedUntil = 0;
function getBoomlingsBases() {
    const list = [];
    const pushUrl = (raw) => {
        const clean = String(raw || '').trim().replace(/\/+$/, '');
        if (clean && /^https?:\/\//i.test(clean) && !list.includes(clean))
            list.push(clean);
    };
    pushUrl(process.env.GD_BOOMLINGS_PROXY);
    const fallbacks = String(process.env.GD_BOOMLINGS_FALLBACK_URLS || process.env.GD_BOOMLINGS_FALLBACK_URL || '');
    for (const part of fallbacks.split(','))
        pushUrl(part);
    pushUrl(BOOMLINGS_OFFICIAL);
    return list;
}
async function relayBoomlingsViaWorker(endpoint, bodyStr) {
    try {
        const linkRuntime = require('../../utils/linkRuntime');
        const config = require('../../config');
        const hub = linkRuntime?.getHub?.();
        const secret = String(config?.dbBridgeSecret || '').trim();
        if (!hub || !secret)
            return { ok: false, text: null, err: !hub ? 'no-link-hub' : 'no-bridge-secret' };
        const connected = hub.workersConnected?.() || [];
        if (!connected.length)
            return { ok: false, text: null, err: 'no-workers-connected' };
        let lastErr = '';
        for (const w of connected) {
            try {
                const resp = await hub.forward(w.worker, {
                    method: 'POST',
                    path: `/api/internal/gd-proxy/${endpoint}`,
                    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-gd-internal': secret },
                    body: Buffer.from(bodyStr, 'utf8'),
                });
                if (resp && resp.status >= 200 && resp.status < 300) {
                    const text = Buffer.isBuffer(resp.body) ? resp.body.toString('utf8').trim() : String(resp.body || '').trim();
                    return { ok: true, text };
                }
                lastErr = `worker:${w.worker} HTTP ${resp?.status ?? 502}`;
            }
            catch (e) {
                lastErr = `worker:${w.worker} ${e?.message || e}`;
            }
        }
        return { ok: false, text: null, err: lastErr };
    }
    catch {
        return { ok: false, text: null };
    }
}
function boomlingsCacheTtl(endpoint) {
    if (endpoint === 'getGJDailyLevel.php' || endpoint === 'getGJScores20.php')
        return 5 * 60_000;
    if (endpoint === 'getGJComments21.php' || endpoint === 'getGJAccountComments20.php')
        return 45_000;
    return 2 * 60_000;
}
const ASSET_HEADERS = {
    'User-Agent': 'PettoBot/GP1 (+https://petto.sbs)',
    Accept: 'application/json,image/webp,image/png,*/*;q=0.8',
};
const DIFF_URL_KEY = {
    Auto: 'auto', Easy: 'easy', Normal: 'normal', Hard: 'hard', Harder: 'harder', Insane: 'insane',
    'Easy Demon': 'easyDemon', 'Medium Demon': 'mediumDemon', 'Hard Demon': 'hardDemon',
    'Insane Demon': 'insaneDemon', 'Extreme Demon': 'extremeDemon', NA: 'na',
};
const ICON_FORMS = ['cube', 'ship', 'ball', 'ufo', 'wave', 'robot', 'spider', 'swing', 'jetpack'];
const PROFILE_ICON_FIELD = {
    cube: 'icon', ship: 'ship', ball: 'ball', ufo: 'ufo', wave: 'wave',
    robot: 'robot', spider: 'spider', swing: 'swing', jetpack: 'jetpack',
};
const OFFICIAL_SONGS = [
    'Stay Inside Me', 'Stereo Madness', 'Back On Track', 'Polargeist', 'Dry Out', 'Base After Base',
    'Can\'t Let Go', 'Jumper', 'Time Machine', 'Cycles', 'xStep', 'Clutterfunk', 'Theory of Everything',
    'Electroman Adventures', 'Clubstep', 'Electrodynamix', 'Hexagon Force', 'Blast Processing',
    'Theory of Everything 2', 'Geometrical Dominator', 'Deadlocked', 'Fingerdash', 'Dash',
];
const LENGTH_NAMES = ['Tiny', 'Short', 'Medium', 'Long', 'XL', 'Platformer'];
const ORBS_BY_STARS = [0, 0, 50, 75, 125, 175, 225, 275, 350, 425, 500];
const PRIVACY_LABELS = { 0: 'all', 1: 'friends', 2: 'off' };
const NO_THUMB = 'https://raw.githubusercontent.com/cdc-sys/level-thumbs-mod/main/resources/noThumb.png';
async function fetchBuf(url, timeoutMs = 6500) {
    try {
        const res = await fetch(url, { headers: ASSET_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok)
            return null;
        return Buffer.from(await res.arrayBuffer());
    }
    catch {
        return null;
    }
}
async function boomlingsPost(endpoint, params, timeoutMs = 8000, noCache = false) {
    const bodyStr = new URLSearchParams({ secret: BOOMLINGS_SECRET, ...params }).toString();
    const cacheKey = `${endpoint}?${bodyStr}`;
    const now = Date.now();
    if (!noCache) {
        const cached = boomlingsCache.get(cacheKey);
        if (cached && cached.expiresAt > now)
            return cached.value;
    }
    const saveAndReturn = (text) => {
        if (!text || text === '-1' || text === '-2')
            return null;
        if (boomlingsCache.size >= BOOMLINGS_CACHE_MAX) {
            const firstKey = boomlingsCache.keys().next().value;
            if (firstKey)
                boomlingsCache.delete(firstKey);
        }
        boomlingsCache.set(cacheKey, { value: text, expiresAt: now + boomlingsCacheTtl(endpoint) });
        return text;
    };
    // If direct Boomlings recently returned 403 on this instance (e.g. Discloud primary IP),
    // prefer relaying through a connected worker shard immediately before retrying direct.
    let triedRelay = false;
    if (directBlockedUntil > now) {
        triedRelay = true;
        const relayed = await relayBoomlingsViaWorker(endpoint, bodyStr);
        if (relayed.ok)
            return saveAndReturn(relayed.text || '');
    }
    const bases = getBoomlingsBases();
    const secretHeader = String(process.env.GD_BOOMLINGS_FALLBACK_SECRET || '').trim();
    let lastErr = '';
    for (const base of bases) {
        const isOfficial = base === BOOMLINGS_OFFICIAL;
        const headers = {
            'User-Agent': '',
            'Content-Type': 'application/x-www-form-urlencoded',
        };
        if (!isOfficial && secretHeader)
            headers['x-gd-secret'] = secretHeader;
        try {
            const res = await fetch(`${base}/${endpoint}`, {
                method: 'POST',
                headers,
                body: bodyStr,
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res.ok) {
                lastErr = `${base} HTTP ${res.status}`;
                if (isOfficial && res.status === 403)
                    directBlockedUntil = Date.now() + 30 * 60_000;
                continue;
            }
            return saveAndReturn((await res.text()).trim());
        }
        catch (err) {
            lastErr = `${base} ${err?.message || err}`;
        }
    }
    // Final automatic fallback: relay through any connected worker shard over the WebSocket link
    if (!triedRelay) {
        const relayed = await relayBoomlingsViaWorker(endpoint, bodyStr);
        if (relayed.ok)
            return saveAndReturn(relayed.text || '');
        if (relayed.err)
            lastErr = `${lastErr}; ${relayed.err}`;
    }
    if (lastErr)
        console.warn(`[GP1] Boomlings ${endpoint} failed across all routes: ${lastErr}`);
    return null;
}
function parseKv(raw, sep = ':') {
    const parts = raw.split(sep);
    const out = {};
    for (let i = 0; i + 1 < parts.length; i += 2)
        out[parts[i]] = parts[i + 1];
    return out;
}
function decodeB64Url(str) {
    if (!str)
        return '';
    try {
        const norm = str.replace(/-/g, '+').replace(/_/g, '/');
        return Buffer.from(norm, 'base64').toString('utf8');
    }
    catch {
        return '';
    }
}
function parseCsvNums(raw) {
    if (!raw)
        return [];
    return raw.split(',').map((n) => parseInt(n, 10) || 0);
}
function parseBoomlingsProfile(kv) {
    const d55 = parseCsvNums(kv['55']);
    const c56 = parseCsvNums(kv['56']);
    const p57 = parseCsvNums(kv['57']);
    const msgState = parseInt(kv['18'] ?? '0', 10) || 0;
    const cmtState = parseInt(kv['50'] ?? '0', 10) || 0;
    return {
        username: kv['1'] || '',
        playerID: kv['2'] || '',
        accountID: kv['16'] || '',
        stars: parseInt(kv['3'] ?? '0', 10) || 0,
        demons: parseInt(kv['4'] ?? '0', 10) || 0,
        rank: parseInt(kv['30'] ?? kv['6'] ?? '0', 10) || 0,
        cp: parseInt(kv['8'] ?? '0', 10) || 0,
        coins: parseInt(kv['13'] ?? '0', 10) || 0,
        userCoins: parseInt(kv['17'] ?? '0', 10) || 0,
        diamonds: parseInt(kv['46'] ?? '0', 10) || 0,
        moons: parseInt(kv['52'] ?? '0', 10) || 0,
        col1: parseInt(kv['10'] ?? '0', 10) || 0,
        col2: parseInt(kv['11'] ?? '3', 10) || 0,
        colG: parseInt(kv['51'] ?? kv['11'] ?? '3', 10) || 0,
        glow: kv['28'] === '1' || kv['15'] === '2',
        icon: parseInt(kv['21'] ?? kv['9'] ?? '1', 10) || 1,
        ship: parseInt(kv['22'] ?? '1', 10) || 1,
        ball: parseInt(kv['23'] ?? '1', 10) || 1,
        ufo: parseInt(kv['24'] ?? '1', 10) || 1,
        wave: parseInt(kv['25'] ?? '1', 10) || 1,
        robot: parseInt(kv['26'] ?? '1', 10) || 1,
        spider: parseInt(kv['43'] ?? '1', 10) || 1,
        swing: parseInt(kv['53'] ?? '1', 10) || 1,
        jetpack: parseInt(kv['54'] ?? '1', 10) || 1,
        youtube: kv['20'] || '',
        twitter: kv['44'] || '',
        twitch: kv['45'] || '',
        discord: kv['58'] || '',
        instagram: kv['59'] || '',
        tiktok: kv['60'] || '',
        followers: parseInt(kv['67'] ?? '0', 10) || 0,
        friendRequests: kv['19'] !== '1',
        messages: PRIVACY_LABELS[msgState] || 'all',
        commentHistory: PRIVACY_LABELS[cmtState] || 'all',
        groupInvites: PRIVACY_LABELS[parseInt(kv['62'] ?? '0', 10) || 0] || 'all',
        moderator: parseInt(kv['49'] ?? '0', 10) || 0,
        classicDemonsCompleted: {
            easy: d55[0] || 0, medium: d55[1] || 0, hard: d55[2] || 0, insane: d55[3] || 0, extreme: d55[4] || 0, weekly: d55[10] || 0,
        },
        platformerDemonsCompleted: {
            easy: d55[5] || 0, medium: d55[6] || 0, hard: d55[7] || 0, insane: d55[8] || 0, extreme: d55[9] || 0,
        },
        classicLevelsCompleted: {
            auto: c56[0] || 0, easy: c56[1] || 0, normal: c56[2] || 0, hard: c56[3] || 0, harder: c56[4] || 0, insane: c56[5] || 0, daily: c56[6] || 0,
        },
        platformerLevelsCompleted: {
            auto: p57[0] || 0, easy: p57[1] || 0, normal: p57[2] || 0, hard: p57[3] || 0, harder: p57[4] || 0, insane: p57[5] || 0,
        },
    };
}
function resolveDifficulty(kv) {
    if (kv['25'] === '1')
        return 'Auto';
    if (kv['17'] === '1') {
        const dt = parseInt(kv['43'] ?? '3', 10);
        if (dt === 3)
            return 'Easy Demon';
        if (dt === 4)
            return 'Medium Demon';
        if (dt === 0)
            return 'Hard Demon';
        if (dt === 5)
            return 'Insane Demon';
        if (dt === 6)
            return 'Extreme Demon';
        return 'Hard Demon';
    }
    const denom = parseInt(kv['8'] ?? '0', 10);
    const num = parseInt(kv['9'] ?? '0', 10);
    if (!denom)
        return 'NA';
    const val = Math.round(num / denom) * 10;
    if (val === 10)
        return 'Easy';
    if (val === 20)
        return 'Normal';
    if (val === 30)
        return 'Hard';
    if (val === 40)
        return 'Harder';
    if (val === 50)
        return 'Insane';
    return 'NA';
}
function parseBoomlingsLevel(kv, creators = new Map(), songs = new Map()) {
    const playerID = kv['6'] || '';
    const creator = creators.get(playerID);
    const customSongId = parseInt(kv['35'] ?? '0', 10) || 0;
    const officialIdx = parseInt(kv['12'] ?? '0', 10) || 0;
    const songInfo = customSongId ? songs.get(String(customSongId)) : null;
    const stars = parseInt(kv['18'] ?? '0', 10) || 0;
    const epicTier = parseInt(kv['42'] ?? '0', 10) || 0;
    const lengthIdx = parseInt(kv['15'] ?? '0', 10) || 0;
    const likes = parseInt(kv['14'] ?? '0', 10) || 0;
    const gv = parseInt(kv['13'] ?? '22', 10) || 22;
    const songIds = kv['52'] ? kv['52'].split(',').filter(Boolean) : [];
    const sfxIds = kv['53'] ? kv['53'].split(',').filter(Boolean) : [];
    const copiedID = parseInt(kv['30'] ?? '0', 10) || 0;
    return {
        id: kv['1'] || '',
        name: kv['2'] || 'Sin nombre',
        description: decodeB64Url(kv['3'] || '') || '(Sin descripción)',
        version: parseInt(kv['5'] ?? '1', 10) || 1,
        playerID,
        accountID: creator?.accountID || '',
        author: creator?.username || '-',
        downloads: parseInt(kv['10'] ?? '0', 10) || 0,
        likes,
        disliked: likes < 0,
        length: LENGTH_NAMES[lengthIdx] || 'Medium',
        platformer: lengthIdx === 5,
        stars,
        orbs: ORBS_BY_STARS[stars] ?? (stars >= 10 ? 500 : 0),
        difficulty: resolveDifficulty(kv),
        demon: kv['17'] === '1',
        auto: kv['25'] === '1',
        featured: (parseInt(kv['19'] ?? '0', 10) || 0) > 0,
        epic: epicTier === 1,
        legendary: epicTier === 2,
        mythic: epicTier === 3,
        coins: parseInt(kv['37'] ?? '0', 10) || 0,
        verifiedCoins: kv['38'] === '1',
        objects: parseInt(kv['45'] ?? '0', 10) || 0,
        copiedID,
        twoPlayer: kv['31'] === '1',
        gameVersion: gv >= 20 ? `${(gv / 10).toFixed(1)}` : `1.${gv}`,
        songID: customSongId || officialIdx,
        songName: songInfo?.name || OFFICIAL_SONGS[officialIdx + 1] || 'Official Song',
        songAuthor: songInfo?.author || 'RobTop',
        songCount: Math.max(1, songIds.length),
        sfxCount: sfxIds.length,
    };
}
function parseBoomlingsLevelList(raw) {
    const [levelsPart = '', creatorsPart = '', songsPart = ''] = raw.split('#');
    const creators = new Map();
    for (const chunk of creatorsPart.split('|')) {
        const [pid, uname, aid] = chunk.split(':');
        if (pid && uname)
            creators.set(pid, { username: uname, accountID: aid || '' });
    }
    const songs = new Map();
    for (const chunk of songsPart.split('~:~')) {
        const skv = parseKv(chunk, '~|~');
        if (skv['1'])
            songs.set(skv['1'], { name: skv['2'] || 'Unknown', author: skv['4'] || 'Unknown' });
    }
    const out = [];
    for (const entry of levelsPart.split('|')) {
        if (!entry)
            continue;
        const kv = parseKv(entry);
        if (kv['1'])
            out.push(parseBoomlingsLevel(kv, creators, songs));
    }
    return out;
}
async function fetchGDProfile(username) {
    const q = username.trim();
    if (!q)
        return null;
    let accountID = /^\d+$/.test(q) ? q : '';
    if (!accountID) {
        const searchRaw = await boomlingsPost('getGJUsers20.php', { str: q });
        if (!searchRaw)
            return null;
        const entries = searchRaw.split('#')[0].split('|').filter(Boolean).map((e) => parseKv(e));
        const exact = entries.find((e) => (e['1'] || '').toLowerCase() === q.toLowerCase()) ?? entries[0];
        if (!exact?.['16'])
            return null;
        accountID = exact['16'];
    }
    const infoRaw = await boomlingsPost('getGJUserInfo20.php', { targetAccountID: accountID });
    if (!infoRaw)
        return null;
    const profile = parseBoomlingsProfile(parseKv(infoRaw));
    return profile.username ? profile : null;
}
async function searchGDLevels(query, opts = {}) {
    const page = Math.max(0, opts.page ?? 0);
    const count = Math.max(1, Math.min(10, opts.count ?? 5));
    let type = '0';
    let str = query.trim();
    if (opts.playerId) {
        type = '5';
        str = opts.playerId;
    }
    else if (opts.accountId) {
        const infoRaw = await boomlingsPost('getGJUserInfo20.php', { targetAccountID: opts.accountId });
        const pid = infoRaw ? parseKv(infoRaw)['2'] : '';
        if (!pid)
            return [];
        type = '5';
        str = pid;
    }
    else if (opts.creator) {
        const profile = await fetchGDProfile(str);
        if (!profile?.playerID)
            return [];
        type = '5';
        str = String(profile.playerID);
    }
    const raw = await boomlingsPost('getGJLevels21.php', { type, str, page: String(page) });
    if (!raw)
        return [];
    return parseBoomlingsLevelList(raw).slice(0, count);
}
async function fetchDWE(kind, index = 0) {
    const safeIdx = Math.max(0, Math.trunc(index) || 0);
    const page = Math.floor(safeIdx / 10);
    const slot = safeIdx % 10;
    const listType = kind === 'daily' ? '21' : kind === 'weekly' ? '22' : '23';
    const [raw, dailyMeta] = await Promise.all([
        boomlingsPost('getGJLevels21.php', { type: listType, page: String(page) }),
        kind === 'event'
            ? Promise.resolve(null)
            : boomlingsPost('getGJDailyLevel.php', { type: kind === 'daily' ? '0' : '1' }),
    ]);
    if (!raw)
        return null;
    const levels = parseBoomlingsLevelList(raw);
    const level = levels[slot];
    if (!level)
        return null;
    let dweNumber = null;
    if (dailyMeta) {
        const rawNum = parseInt(dailyMeta.split('|')[0] || '0', 10) || 0;
        if (rawNum > 0) {
            const latest = kind === 'weekly' && rawNum > 100000 ? rawNum - 100000 : rawNum;
            dweNumber = Math.max(1, latest - safeIdx);
        }
    }
    else if (kind === 'event') {
        const totalPart = raw.split('#')[3] || '';
        const totalNum = parseInt(totalPart.split(':')[0] || '0', 10) || 0;
        if (totalNum > 0)
            dweNumber = Math.max(1, totalNum - safeIdx);
    }
    return { ...level, dweNumber, dweKind: kind, dweIndex: safeIdx };
}
async function fetchTopLeaderboard(stat = 'stars') {
    const type = stat === 'cp' ? 'creators' : 'top';
    const raw = await boomlingsPost('getGJScores20.php', { type, count: '100' });
    if (!raw)
        return [];
    return raw.split('|').filter(Boolean).map((entry) => parseBoomlingsProfile(parseKv(entry)));
}
async function fetchAccountCommentsPage(accountId, page = 0, opts = {}) {
    const raw = await boomlingsPost('getGJAccountComments20.php', { accountID: String(accountId), page: String(Math.max(0, page)) }, 8000, Boolean(opts.noCache));
    if (!raw)
        return { items: [], total: 0 };
    const [listPart = '', pagePart = ''] = raw.split('#');
    const total = parseInt(pagePart.split(':')[0] || '0', 10) || 0;
    const items = listPart.split('|').filter(Boolean).map((entry) => {
        const kv = parseKv(entry, '~');
        return {
            text: decodeB64Url(kv['2'] || '').trim() || '(empty)',
            likes: parseInt(kv['4'] ?? '0', 10) || 0,
            age: kv['9'] || '',
        };
    });
    return { items, total: Math.max(total, items.length) };
}
async function fetchAccountComments(accountId, page = 0) {
    const { items } = await fetchAccountCommentsPage(accountId, page);
    return items.slice(0, 8);
}
async function fetchLevelCommentsPage(levelId, page = 0, mode = 0) {
    const raw = await boomlingsPost('getGJComments21.php', {
        levelID: String(levelId),
        page: String(Math.max(0, page)),
        mode: String(mode),
        count: '10',
    });
    if (!raw)
        return { items: [], total: 0 };
    const [listPart = '', pagePart = ''] = raw.split('#');
    const total = parseInt(pagePart.split(':')[0] || '0', 10) || 0;
    const items = listPart.split('|').filter(Boolean).map((entry) => {
        const [cmtPart = '', userPart = ''] = entry.split(':');
        const ckv = parseKv(cmtPart, '~');
        const ukv = parseKv(userPart, '~');
        return {
            author: ukv['1'] || 'Player',
            text: decodeB64Url(ckv['2'] || '').trim() || '(empty)',
            likes: parseInt(ckv['4'] ?? '0', 10) || 0,
            percent: parseInt(ckv['10'] ?? '0', 10) || 0,
            age: ckv['9'] || '',
        };
    });
    return { items, total: Math.max(total, items.length) };
}
async function fetchLevelComments(levelId, page = 0, mode = 1) {
    const { items } = await fetchLevelCommentsPage(levelId, page, mode);
    return items.slice(0, 8);
}
async function fetchLatestRated(count = 5) {
    const raw = await boomlingsPost('getGJLevels21.php', { type: '11', page: '0' }, 8000, true);
    if (!raw)
        return [];
    return parseBoomlingsLevelList(raw).slice(0, Math.max(1, Math.min(10, count)));
}
async function fetchGDLists(accountId, page = 0) {
    const raw = await boomlingsPost('getGJLevelLists.php', { type: '5', str: String(accountId), page: String(Math.max(0, page)) });
    if (!raw)
        return { items: [], total: 0 };
    const [listPart = '', pagePart = ''] = raw.split('#');
    const total = parseInt(pagePart.split(':')[0] || '0', 10) || 0;
    const items = listPart.split('|').filter(Boolean).map((entry) => {
        const kv = parseKv(entry);
        const levelIds = (kv['51'] || '').split(',').filter(Boolean);
        return {
            id: kv['1'] || '',
            name: kv['2'] || 'Untitled List',
            description: decodeB64Url(kv['3'] || '') || '',
            author: kv['50'] || 'Unknown',
            downloads: parseInt(kv['10'] ?? '0', 10) || 0,
            likes: parseInt(kv['14'] ?? '0', 10) || 0,
            diamonds: parseInt(kv['55'] ?? '0', 10) || 0,
            levelIds,
        };
    }).filter((x) => x.id);
    return { items, total: Math.max(total, items.length) };
}
async function fetchGDLeaderboard(accountId, stat = 'stars') {
    const targetId = String(accountId);
    // Try GDBrowser relative leaderboard first (works when a host/worker IP is not Cloudflare-challenged)
    try {
        const statParam = stat === 'cp' ? '&creator=1' : stat === 'moons' ? '&moons=1' : '';
        const res = await fetch(`https://gdbrowser.com/api/leaderboard?type=relative&accountID=${encodeURIComponent(targetId)}&count=25${statParam}`, {
            headers: ASSET_HEADERS,
            signal: AbortSignal.timeout(4500),
        });
        if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data) && data.length)
                return data;
        }
    }
    catch { }
    const type = stat === 'cp' ? 'creators' : 'top';
    const raw = await boomlingsPost('getGJScores20.php', { type, count: '100' });
    const rows = raw
        ? raw.split('|').filter(Boolean).map((entry) => parseBoomlingsProfile(parseKv(entry)))
        : [];
    const idx = rows.findIndex((r) => String(r.accountID) === targetId);
    if (idx >= 0) {
        const start = Math.max(0, idx - 5);
        return rows.slice(start, start + 11);
    }
    const infoRaw = await boomlingsPost('getGJUserInfo20.php', { targetAccountID: targetId });
    const self = infoRaw ? parseBoomlingsProfile(parseKv(infoRaw)) : null;
    if (self && self.username)
        return [...rows.slice(0, 5), self];
    return rows.slice(0, 10);
}
async function fetchAREDLRank(levelId) {
    try {
        const res = await fetch(`https://api.aredl.net/v2/api/aredl/levels/${encodeURIComponent(String(levelId))}`, {
            headers: ASSET_HEADERS,
            signal: AbortSignal.timeout(7000),
        });
        if (!res.ok)
            return null;
        const data = await res.json();
        return typeof data?.position === 'number' && data.position > 0 ? data.position : null;
    }
    catch {
        return null;
    }
}
async function fetchThumbUrl(levelId) {
    try {
        const res = await fetch(`https://levelthumbs.prevter.me/thumbnail/${levelId}/info`, {
            signal: AbortSignal.timeout(3500),
        });
        if (res.ok)
            return `https://levelthumbs.prevter.me/thumbnail/${levelId}`;
    }
    catch { }
    return NO_THUMB;
}
function buildDiffIconUrl(level) {
    const typeStr = level.mythic ? 'mythic' : level.legendary ? 'legendary' : level.epic ? 'epic' : level.featured ? 'feature' : 'none';
    const diffKey = DIFF_URL_KEY[String(level.difficulty ?? '')] || 'na';
    const coins = Number(level.coins ?? 0);
    const coinStr = coins > 0 ? `${coins}${level.verifiedCoins ? 'v' : 'u'}` : 'none';
    const stars = Number(level.stars ?? 0);
    const ratingStr = stars > 0 ? `${stars}s` : 'none';
    return `https://autonick.github.io/diff-faces/levels/${typeStr}/${diffKey}/${coinStr}/${ratingStr}.png`;
}
// ─── UHD Icon Kit Renderer (gdicon.oat.zone + GP1 Rust WASM Tight Crop) ──────
const iconCache = new Map();
const ICON_CACHE_MAX = 250;
async function fetchIconBufWithRetry(url) {
    const cached = iconCache.get(url);
    if (cached)
        return cached;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const res = await fetch(url, { headers: ASSET_HEADERS, signal: AbortSignal.timeout(8000) });
            if (res.ok) {
                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.length > 64) {
                    if (iconCache.size >= ICON_CACHE_MAX) {
                        const firstKey = iconCache.keys().next().value;
                        if (firstKey)
                            iconCache.delete(firstKey);
                    }
                    iconCache.set(url, buf);
                    return buf;
                }
            }
        }
        catch { }
        if (attempt < 2)
            await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
    return null;
}
/** Fetches a single UHD GD icon form and applies GP1 Rust WASM tight alpha cropping. */
async function renderIcon(form, iconNum, col1, col2, showGlow = false, colG = null) {
    const glowParam = showGlow ? `&glow=1${colG != null ? `&color3=${colG}` : ''}` : '';
    const url = `https://gdicon.oat.zone/icon.png?type=${encodeURIComponent(form)}&value=${Math.max(1, iconNum || 1)}&color1=${col1}&color2=${col2}${glowParam}`;
    const buf = await fetchIconBufWithRetry(url);
    if (!buf)
        return null;
    const img = await loadImage(buf);
    const c = createCanvas(img.width, img.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, img.width, img.height);
    const bounds = findCropBounds(id.data, img.width, img.height, 10, 2);
    if (!bounds)
        return c;
    const out = createCanvas(bounds.w, bounds.h);
    out.getContext('2d').drawImage(c, bounds.x, bounds.y, bounds.w, bounds.h, 0, 0, bounds.w, bounds.h);
    return out;
}
/** Renders the player's featured cube icon PNG for the profile thumbnail accessory. */
async function renderThumbIconBuffer(profile) {
    const col1 = Number(profile.col1 ?? 0);
    const col2 = Number(profile.col2 ?? 3);
    const colG = profile.colG != null ? Number(profile.colG) : col2;
    const showGlow = Boolean(profile.glow);
    const iconCanvas = await renderIcon('cube', Number(profile.icon ?? 1), col1, col2, showGlow, colG).catch(() => null);
    return iconCanvas ? iconCanvas.toBuffer('image/png') : null;
}
/** Renders both the cube thumbnail and full 9-Icon Kit PNG strip with concurrency=2 to avoid gdicon 502s. */
async function renderProfileIcons(profile) {
    const col1 = Number(profile.col1 ?? 0);
    const col2 = Number(profile.col2 ?? 3);
    const colG = profile.colG != null ? Number(profile.colG) : col2;
    const showGlow = Boolean(profile.glow);
    const rendered = new Array(ICON_FORMS.length).fill(null);
    let cursor = 0;
    const worker = async () => {
        while (cursor < ICON_FORMS.length) {
            const idx = cursor++;
            const form = ICON_FORMS[idx];
            rendered[idx] = await renderIcon(form, Number(profile[PROFILE_ICON_FIELD[form]] ?? 1), col1, col2, showGlow, colG).catch(() => null);
        }
    };
    await Promise.all([worker(), worker()]);
    const thumb = rendered[0] ? rendered[0].toBuffer('image/png') : null;
    const valid = rendered.filter(Boolean);
    if (!valid.length)
        return { thumb, kit: null };
    // Scale each tightly-cropped icon naturally (wide forms like ship/ufo/spider keep their true width instead of shrinking into a square cell).
    const targetH = 128;
    const maxW = 196;
    const padX = 24;
    const padY = 16;
    const gap = 26;
    const sized = valid.map((img) => {
        const scale = Math.min(targetH / Math.max(1, img.height), maxW / Math.max(1, img.width));
        return {
            img,
            dw: Math.max(1, Math.round(img.width * scale)),
            dh: Math.max(1, Math.round(img.height * scale)),
        };
    });
    const totalW = padX * 2 + sized.reduce((acc, s) => acc + s.dw, 0) + gap * Math.max(0, sized.length - 1);
    const totalH = targetH + padY * 2;
    const strip = createCanvas(totalW, totalH);
    const sctx = strip.getContext('2d');
    sctx.imageSmoothingQuality = 'high';
    let x = padX;
    for (const { img, dw, dh } of sized) {
        const cy = padY + Math.round((targetH - dh) / 2);
        sctx.drawImage(img, x, cy, dw, dh);
        x += dw + gap;
    }
    return { thumb, kit: strip.toBuffer('image/png') };
}
/** Renders a full horizontal UHD 9-Icon Kit PNG strip for a Boomlings profile. */
async function renderIconKitBuffer(profile) {
    const { kit } = await renderProfileIcons(profile);
    return kit;
}
/** Renders a compact 1000×260 songCard-style level banner: difficulty face on the left, level thumbnail + auto-fit text on the right. */
async function renderLevelBannerBuffer(level, thumbUrl) {
    if (!thumbUrl || thumbUrl.endsWith('noThumb.png'))
        return null;
    const diffUrl = buildDiffIconUrl(level);
    const [thumbBuf, diffBuf] = await Promise.all([fetchBuf(thumbUrl, 6000), fetchBuf(diffUrl, 6000)]);
    if (!thumbBuf)
        return null;
    registerCardFonts();
    const [thumbImg, diffImg] = await Promise.all([
        loadImage(thumbBuf).catch(() => null),
        diffBuf ? loadImage(diffBuf).catch(() => null) : Promise.resolve(null),
    ]);
    if (!thumbImg)
        return null;
    const W = 1000;
    const H = 260;
    const GAP = 28;
    const RADIUS = 30;
    const PAD = 36;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    const roundRect = (x, y, w, h, r) => {
        const rr = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + rr, y);
        ctx.arcTo(x + w, y, x + w, y + h, rr);
        ctx.arcTo(x + w, y + h, x, y + h, rr);
        ctx.arcTo(x, y + h, x, y, rr);
        ctx.arcTo(x, y, x + w, y, rr);
        ctx.closePath();
    };
    const drawCover = (img, x, y, w, h) => {
        const scale = Math.max(w / Math.max(1, img.width), h / Math.max(1, img.height));
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    };
    const drawBlurred = (img, x, y, w, h) => {
        let source = img;
        for (const sz of [24, 96]) {
            const small = createCanvas(sz, Math.max(8, Math.round(sz * (h / w))));
            const sctx = small.getContext('2d');
            sctx.imageSmoothingQuality = 'high';
            const scale = Math.max(small.width / Math.max(1, source.width), small.height / Math.max(1, source.height));
            sctx.drawImage(source, (small.width - source.width * scale) / 2, (small.height - source.height * scale) / 2, source.width * scale, source.height * scale);
            source = small;
        }
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, x, y, w, h);
    };
    const fitText = (text, maxW) => {
        if (ctx.measureText(text).width <= maxW)
            return text;
        let cut = text;
        while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxW)
            cut = cut.slice(0, -1);
        return `${cut.trimEnd()}…`;
    };
    // Left square (260×260): blurred thumb backdrop + alpha-trimmed difficulty face centered pixel-perfectly
    ctx.save();
    roundRect(0, 0, H, H, RADIUS);
    ctx.clip();
    drawBlurred(thumbImg, 0, 0, H, H);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
    ctx.fillRect(0, 0, H, H);
    if (diffImg) {
        const dc = createCanvas(diffImg.width, diffImg.height);
        const dctx = dc.getContext('2d');
        dctx.drawImage(diffImg, 0, 0);
        const did = dctx.getImageData(0, 0, diffImg.width, diffImg.height);
        const bounds = findCropBounds(did.data, diffImg.width, diffImg.height, 12, 2);
        const sx = bounds ? bounds.x : 0;
        const sy = bounds ? bounds.y : 0;
        const sw = bounds ? bounds.w : diffImg.width;
        const sh = bounds ? bounds.h : diffImg.height;
        const maxFace = 196;
        const s = Math.min(maxFace / Math.max(1, sw), maxFace / Math.max(1, sh));
        const fw = Math.round(sw * s);
        const fh = Math.round(sh * s);
        ctx.drawImage(diffImg, sx, sy, sw, sh, Math.round((H - fw) / 2), Math.round((H - fh) / 2), fw, fh);
    }
    ctx.restore();
    // Right panoramic card (712×260): crisp level thumbnail with cover-fit + readable left gradient
    const px = H + GAP;
    const pw = W - px;
    ctx.save();
    roundRect(px, 0, pw, H, RADIUS);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    drawCover(thumbImg, px, 0, pw, H);
    const shade = ctx.createLinearGradient(px, 0, px + pw, 0);
    shade.addColorStop(0, 'rgba(0, 0, 0, 0.80)');
    shade.addColorStop(0.55, 'rgba(0, 0, 0, 0.44)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.14)');
    ctx.fillStyle = shade;
    ctx.fillRect(px, 0, pw, H);
    ctx.restore();
    // Auto-fit title, creator, and difficulty/stars metadata
    const tx = px + PAD;
    const maxW = pw - PAD * 2;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const title = String(level.name || 'Level');
    const subtitle = `by ${level.author || 'Unknown'}`;
    const starUnit = level.platformer ? 'Moons' : 'Stars';
    const detailParts = [
        level.difficulty || 'NA',
        Number(level.stars ?? 0) > 0 ? `${level.stars} ${starUnit}` : null,
        level.length || null,
    ].filter(Boolean);
    const lines = [title, subtitle, detailParts.join(' · ')];
    const sizes = [52, 32, 24];
    const weights = [800, 500, 400];
    const colors = ['#ffffff', 'rgba(255,255,255,0.88)', 'rgba(255,255,255,0.72)'];
    const heights = [62, 42, 34];
    const totalH = heights.reduce((a, b) => a + b, 0);
    let y = (H - totalH) / 2;
    lines.forEach((line, idx) => {
        ctx.font = canvasFont('Poppins', weights[idx], sizes[idx]);
        ctx.fillStyle = colors[idx];
        y += heights[idx];
        ctx.fillText(fitText(line, maxW), tx, y - (heights[idx] - sizes[idx]) / 2 - 4);
    });
    return canvas.toBuffer('image/png');
}
let bmFontsCache = null;
function parseFnt(text) {
    const chars = {};
    const cm = text.match(/common lineHeight=(\d+) base=(\d+)/);
    const lineHeight = cm ? +cm[1] : 104;
    const base = cm ? +cm[2] : 59;
    for (const line of text.split('\n')) {
        const m = line.match(/char id=(\d+)\s+x=(\d+)\s+y=(\d+)\s+width=(\d+)\s+height=(\d+)\s+xoffset=(-?\d+)\s+yoffset=(-?\d+)\s+xadvance=(\d+)/);
        if (!m)
            continue;
        chars[+m[1]] = { x: +m[2], y: +m[3], w: +m[4], h: +m[5], xo: +m[6], yo: +m[7], xa: +m[8] };
    }
    return { chars, lineHeight, base };
}
async function loadBMFonts() {
    if (bmFontsCache)
        return bmFontsCache;
    const BASE = 'https://gdcolon.com/assets/fonts/';
    const [goldFnt, goldPng, whiteFnt, whitePng] = await Promise.all([
        fetchBuf(`${BASE}fontgold.fnt`),
        fetchBuf(`${BASE}fontgold.png`),
        fetchBuf(`${BASE}fontwhite.fnt`),
        fetchBuf(`${BASE}fontwhite.png`),
    ]);
    if (!goldFnt || !goldPng)
        return null;
    const goldImg = await loadImage(goldPng);
    const whiteImg = whitePng ? await loadImage(whitePng) : null;
    const goldData = parseFnt(goldFnt.toString('utf8'));
    const whiteData = whiteFnt ? parseFnt(whiteFnt.toString('utf8')) : goldData;
    let orangeImg = goldImg;
    if (whiteImg) {
        const c = createCanvas(whiteImg.width, whiteImg.height);
        const t = c.getContext('2d');
        t.drawImage(whiteImg, 0, 0);
        const id = t.getImageData(0, 0, whiteImg.width, whiteImg.height);
        applyMultiplyTint(id.data, { r: 255, g: 156, b: 64 });
        t.putImageData(id, 0, 0);
        orangeImg = c;
    }
    bmFontsCache = {
        gold: { img: goldImg, ...goldData },
        orange: { img: orangeImg, ...whiteData },
    };
    return bmFontsCache;
}
function bmTextWidth(font, text, scale) {
    let w = 0;
    for (const ch of text) {
        const g = font.chars[ch.charCodeAt(0)];
        if (g)
            w += g.xa * scale;
    }
    return w;
}
function drawBMText(ctx, font, text, x, y, scale, align = 'center') {
    const w = bmTextWidth(font, text, scale);
    let curX = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    for (const ch of text) {
        const g = font.chars[ch.charCodeAt(0)];
        if (!g || g.w === 0) {
            if (g)
                curX += g.xa * scale;
            continue;
        }
        ctx.drawImage(font.img, g.x, g.y, g.w, g.h, Math.round(curX + g.xo * scale), Math.round(y + g.yo * scale), Math.round(g.w * scale), Math.round(g.h * scale));
        curX += g.xa * scale;
    }
}
/** Renders the compact Rateon-style detailed difficulty stats PNG for `/gd profile detailed:true`. */
async function renderDetailedStatsBuffer(profile) {
    const cl = profile.classicLevelsCompleted || {};
    const pl = profile.platformerLevelsCompleted || {};
    const cd = profile.classicDemonsCompleted || {};
    const pd = profile.platformerDemonsCompleted || {};
    const nonDemons = [
        { key: 'auto', c: Number(cl.auto || 0), p: Number(pl.auto || 0) },
        { key: 'easy', c: Number(cl.easy || 0), p: Number(pl.easy || 0) },
        { key: 'normal', c: Number(cl.normal || 0), p: Number(pl.normal || 0) },
        { key: 'hard', c: Number(cl.hard || 0), p: Number(pl.hard || 0) },
        { key: 'harder', c: Number(cl.harder || 0), p: Number(pl.harder || 0) },
        { key: 'insane', c: Number(cl.insane || 0), p: Number(pl.insane || 0) },
    ];
    const demons = [
        { key: 'easyDemon', c: Number(cd.easy || 0), p: Number(pd.easy || 0) },
        { key: 'mediumDemon', c: Number(cd.medium || 0), p: Number(pd.medium || 0) },
        { key: 'hardDemon', c: Number(cd.hard || 0), p: Number(pd.hard || 0) },
        { key: 'insaneDemon', c: Number(cd.insane || 0), p: Number(pd.insane || 0) },
        { key: 'extremeDemon', c: Number(cd.extreme || 0), p: Number(pd.extreme || 0) },
    ];
    const faceCache = {};
    const [fonts] = await Promise.all([
        loadBMFonts(),
        ...[...nonDemons, ...demons].map(async ({ key }) => {
            const buf = await fetchBuf(`https://autonick.github.io/diff-faces/levels/none/${key}/none/none.png`);
            if (buf) {
                const img = await loadImage(buf);
                const c = createCanvas(img.width, img.height);
                const t = c.getContext('2d');
                t.drawImage(img, 0, 0);
                const id = t.getImageData(0, 0, img.width, img.height);
                const b = findCropBounds(id.data, img.width, img.height, 12, 2);
                if (b) {
                    const out = createCanvas(b.w, b.h);
                    out.getContext('2d').drawImage(c, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
                    faceCache[key] = out;
                }
                else {
                    faceCache[key] = img;
                }
            }
        }),
    ]);
    const W = 1380;
    const H = 680;
    const ROW_H = 330;
    const SECGAP = 20;
    const FACE = 112;
    const COL_STEP = 216;
    const HDR_S = 0.56;
    const NUM_S = 0.52;
    const PNUM_S = 0.50;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    const fmt = (n) => n.toLocaleString('en-US');
    const drawRow = (diffs, cTot, pTot, rowY) => {
        const n = diffs.length;
        const span = (n - 1) * COL_STEP;
        const firstCX = Math.round((W - span) / 2);
        if (fonts) {
            const classicStr = `Classic: ${fmt(cTot)}`;
            const platStr = `Platformer: ${fmt(pTot)}`;
            const cW = bmTextWidth(fonts.gold, classicStr, HDR_S);
            const pW = bmTextWidth(fonts.orange, platStr, HDR_S);
            const hdrGap = 76;
            const hdrLeft = Math.round((W - (cW + hdrGap + pW)) / 2);
            drawBMText(ctx, fonts.gold, classicStr, hdrLeft, rowY + 12, HDR_S, 'left');
            drawBMText(ctx, fonts.orange, platStr, Math.round(hdrLeft + cW + hdrGap), rowY + 12, HDR_S, 'left');
        }
        const faceCY = rowY + 132;
        const numY = rowY + 206;
        const platY = rowY + 264;
        for (let i = 0; i < n; i++) {
            const { key, c, p } = diffs[i];
            const fcx = firstCX + i * COL_STEP;
            const img = faceCache[key];
            if (img) {
                const s = Math.min(FACE / Math.max(1, img.width), FACE / Math.max(1, img.height));
                const fw = Math.round(img.width * s);
                const fh = Math.round(img.height * s);
                ctx.drawImage(img, Math.round(fcx - fw / 2), Math.round(faceCY - fh / 2), fw, fh);
            }
            if (fonts) {
                drawBMText(ctx, fonts.gold, fmt(c), fcx, numY, NUM_S);
                drawBMText(ctx, fonts.orange, fmt(p), fcx, platY, PNUM_S);
            }
        }
    };
    drawRow(nonDemons, nonDemons.reduce((s, d) => s + d.c, 0), nonDemons.reduce((s, d) => s + d.p, 0), 0);
    drawRow(demons, demons.reduce((s, d) => s + d.c, 0), demons.reduce((s, d) => s + d.p, 0), ROW_H + SECGAP);
    return canvas.toBuffer('image/png');
}
const isWasmActive = () => wasmActive;
exports.isWasmActive = isWasmActive;
const engineInfo = () => ({
    id: exports.ENGINE_ID,
    name: exports.ENGINE_NAME,
    runtime: wasmActive ? 'rust-wasm' : 'js-fallback',
    version: wasmActive && wasmExports ? wasmExports.gp_version() : exports.ENGINE_VERSION,
});
exports.engineInfo = engineInfo;
