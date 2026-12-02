"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.engineInfo = exports.isWasmActive = exports.gdEmoji = exports.ENGINE_VERSION = exports.ENGINE_NAME = exports.ENGINE_ID = void 0;
exports.applyMultiplyTint = applyMultiplyTint;
exports.findCropBounds = findCropBounds;
exports.rankEmoji = rankEmoji;
exports.resolveGlowColor = resolveGlowColor;
exports.compareHardest = compareHardest;
exports.fetchGDProfile = fetchGDProfile;
exports.searchGDLevels = searchGDLevels;
exports.fetchDWE = fetchDWE;
exports.fetchGDLeaderboard = fetchGDLeaderboard;
exports.fetchAREDLRank = fetchAREDLRank;
exports.fetchThumbUrl = fetchThumbUrl;
exports.buildDiffIconUrl = buildDiffIconUrl;
exports.renderIcon = renderIcon;
exports.renderIconKitBuffer = renderIconKitBuffer;
exports.renderDetailedStatsBuffer = renderDetailedStatsBuffer;
// i18n-ignore-file: Geometry Petto 1 (GP1) engine — loads gp_core.wasm and handles GD APIs & UHD icon rendering.
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/gp/index.js, which is what the bot loads.
const fs = require('node:fs');
const path = require('node:path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { gdEmoji, gdRankEmoji } = require('./emojis');
exports.gdEmoji = gdEmoji;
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
        return '🏅';
    const tier = wasmActive && wasmExports ? wasmExports.gp_rank_tier(r) : (r === 1 ? 0 : r <= 10 ? 1 : r <= 50 ? 2 : r <= 100 ? 3 : r <= 200 ? 4 : r <= 500 ? 5 : r <= 1000 ? 6 : r <= 5000 ? 7 : r <= 10000 ? 8 : r <= 50000 ? 9 : 10);
    return tier === 255 ? '🏅' : gdRankEmoji(tier);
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
// ─── GD Third-Party API Connections (GDBrowser, AREDL, Prevter, Diff-Faces) ──
const GDB_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Accept: 'application/json,image/webp,image/png,*/*;q=0.8',
    Referer: 'https://gdbrowser.com/',
};
const DIFF_URL_KEY = {
    Auto: 'auto', Easy: 'easy', Normal: 'normal', Hard: 'hard', Harder: 'harder', Insane: 'insane',
    'Easy Demon': 'easyDemon', 'Medium Demon': 'mediumDemon', 'Hard Demon': 'hardDemon',
    'Insane Demon': 'insaneDemon', 'Extreme Demon': 'extremeDemon', NA: 'na',
};
const PIXI_FORM = {
    cube: 'player', ship: 'ship', ball: 'player_ball', ufo: 'bird', wave: 'dart',
    robot: 'robot', spider: 'spider', swing: 'swing', jetpack: 'jetpack',
};
const PROFILE_ICON_FIELD = {
    cube: 'icon', ship: 'ship', ball: 'ball', ufo: 'ufo', wave: 'wave',
    robot: 'robot', spider: 'spider', swing: 'swing', jetpack: 'jetpack',
};
const FORM_Y_OFFSET = { ball: -10, ufo: 30, spider: 7, swing: -15 };
const NO_THUMB = 'https://raw.githubusercontent.com/cdc-sys/level-thumbs-mod/main/resources/noThumb.png';
async function fetchBuf(url, timeoutMs = 6500) {
    try {
        const res = await fetch(url, { headers: GDB_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok)
            return null;
        return Buffer.from(await res.arrayBuffer());
    }
    catch {
        return null;
    }
}
async function fetchGDProfile(username) {
    try {
        const res = await fetch(`https://gdbrowser.com/api/profile/${encodeURIComponent(username.trim())}`, {
            headers: GDB_HEADERS,
            signal: AbortSignal.timeout(8000),
        });
        if (!res.ok)
            return null;
        const data = await res.json();
        return data && !data.error && data.username ? data : null;
    }
    catch {
        return null;
    }
}
async function searchGDLevels(query, opts = {}) {
    const page = Math.max(0, opts.page ?? 0);
    const count = Math.max(1, Math.min(10, opts.count ?? 5));
    const url = opts.accountId
        ? `https://gdbrowser.com/api/search/${encodeURIComponent(opts.accountId)}?type=5&count=${count}&page=${page}`
        : `https://gdbrowser.com/api/search/${encodeURIComponent(query.trim())}?count=${count}&page=${page}${opts.creator ? '&user=1' : ''}`;
    try {
        const res = await fetch(url, { headers: GDB_HEADERS, signal: AbortSignal.timeout(8000) });
        if (!res.ok)
            return [];
        const data = await res.json();
        return Array.isArray(data) ? data : [];
    }
    catch {
        return [];
    }
}
async function fetchDWE(kind) {
    const url = kind === 'event'
        ? 'https://gdbrowser.com/api/search/*?type=event&count=1&page=0'
        : `https://gdbrowser.com/api/level/${kind}`;
    try {
        const res = await fetch(url, { headers: GDB_HEADERS, signal: AbortSignal.timeout(8000) });
        if (!res.ok)
            return null;
        const data = await res.json();
        if (Array.isArray(data))
            return data[0] ?? null;
        return data && data.name ? data : null;
    }
    catch {
        return null;
    }
}
async function fetchGDLeaderboard(accountId, stat = 'stars') {
    const extra = stat === 'cp' ? '&creator=1' : stat === 'moons' ? '&moons=1' : '';
    const url = `https://gdbrowser.com/api/leaderboard?type=relative&accountID=${encodeURIComponent(String(accountId))}${extra}`;
    try {
        const res = await fetch(url, { headers: GDB_HEADERS, signal: AbortSignal.timeout(8000) });
        if (!res.ok)
            return [];
        const data = await res.json();
        return Array.isArray(data) ? data : [];
    }
    catch {
        return [];
    }
}
async function fetchAREDLRank(levelId) {
    try {
        const res = await fetch(`https://aredl.net/list/${levelId}`, {
            headers: { 'User-Agent': GDB_HEADERS['User-Agent'], Accept: 'text/html' },
            signal: AbortSignal.timeout(7000),
        });
        if (!res.ok)
            return null;
        const html = await res.text();
        const match = html.match(/<title>#(\d+)\s*-/);
        return match ? parseInt(match[1], 10) : null;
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
// ─── UHD Icon Kit Renderer (Canvas + GP1 Rust WASM Tint & Crop) ──────────────
function parsePlist(xml) {
    const frames = {};
    const block = xml.match(/<key>frames<\/key>\s*<dict>([\s\S]*?)<\/dict>\s*<key>metadata/)?.[1];
    if (!block)
        return frames;
    const re = /<key>([^<]+)<\/key>\s*<dict>([\s\S]*?)<\/dict>/g;
    let m;
    while ((m = re.exec(block)) !== null) {
        const body = m[2];
        const rect = body.match(/<key>textureRect<\/key>\s*<string>\{\{(\d+),(\d+)\},\{(\d+),(\d+)\}\}<\/string>/);
        if (!rect)
            continue;
        const rotated = /<key>textureRotated<\/key>\s*<true\/>/.test(body);
        const offset = body.match(/<key>spriteOffset<\/key>\s*<string>\{(-?\d+),(-?\d+)\}<\/string>/);
        const dw = +rect[3];
        const dh = +rect[4];
        frames[m[1]] = {
            x: +rect[1],
            y: +rect[2],
            w: rotated ? dh : dw,
            h: rotated ? dw : dh,
            rotated,
            ox: offset ? +offset[1] : 0,
            oy: offset ? +offset[2] : 0,
        };
    }
    return frames;
}
function cropAndTint(atlasImg, fr, color) {
    const c = createCanvas(fr.w, fr.h);
    const tctx = c.getContext('2d');
    tctx.drawImage(atlasImg, fr.x, fr.y, fr.w, fr.h, 0, 0, fr.w, fr.h);
    if (color) {
        const id = tctx.getImageData(0, 0, fr.w, fr.h);
        applyMultiplyTint(id.data, color);
        tctx.putImageData(id, 0, 0);
    }
    return c;
}
let robotAnimsCache = null;
async function getRobotAnims() {
    if (!robotAnimsCache) {
        const buf = await fetchBuf('https://gdbrowser.com/iconkit/extradata/robotAnimations.json');
        robotAnimsCache = buf ? JSON.parse(buf.toString('utf8')) : { info: {}, animations: {} };
    }
    return robotAnimsCache;
}
function parseColorRgb(raw, fallback) {
    if (raw && typeof raw === 'object' && 'r' in raw && 'g' in raw && 'b' in raw) {
        const c = raw;
        return { r: Number(c.r) || 0, g: Number(c.g) || 0, b: Number(c.b) || 0 };
    }
    return fallback;
}
/** Renders a single GD icon form in UHD using GP1 Rust WASM multiply tint & tight alpha cropping. */
async function renderIcon(form, iconNum, col1, col2, size = 128, showGlow = true, col3 = null, cropTight = true) {
    const pixiForm = PIXI_FORM[form] || 'player';
    const id = String(iconNum || 1).padStart(2, '0');
    const iconStr = `${pixiForm}_${id}`;
    const base = `https://gdbrowser.com/iconkit/icons/${iconStr}-uhd`;
    const [plistBuf, atlasBuf] = await Promise.all([fetchBuf(`${base}.plist`), fetchBuf(`${base}.png`)]);
    if (!plistBuf || !atlasBuf)
        return null;
    const frames = parsePlist(plistBuf.toString('utf8'));
    const atlasImg = await loadImage(atlasBuf);
    const isComplex = form === 'robot' || form === 'spider';
    const glowCol = col3 || resolveGlowColor(col1, col2);
    const refKey = isComplex ? `${iconStr}_01_glow_001.png` : `${iconStr}_glow_001.png`;
    const refFr = frames[refKey];
    const refSize = isComplex ? (refFr ? Math.max(refFr.w, refFr.h) : 120) : 160;
    const pxScale = (size * (isComplex ? 0.55 : 0.74)) / refSize;
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const cx = size / 2;
    const cy = size / 2 + (FORM_Y_OFFSET[form] || 0) * pxScale;
    const WHITE = { r: 255, g: 255, b: 255 };
    const drawLayer = (sprite, fr, posX, posY, angle = 0, sx = 1, sy = 1) => {
        ctx.save();
        ctx.translate(posX, posY);
        if (angle)
            ctx.rotate((angle * Math.PI) / 180);
        if (sx !== 1 || sy !== 1)
            ctx.scale(sx, sy);
        if (fr.rotated)
            ctx.rotate(-Math.PI / 2);
        ctx.drawImage(sprite, (-fr.w * pxScale) / 2, (-fr.h * pxScale) / 2, fr.w * pxScale, fr.h * pxScale);
        ctx.restore();
    };
    if (!isComplex) {
        const layers = [
            ...(showGlow ? [{ key: `${iconStr}_glow_001.png`, color: glowCol }] : []),
            ...(form === 'ufo' ? [{ key: `${iconStr}_3_001.png`, color: WHITE }] : []),
            { key: `${iconStr}_2_001.png`, color: col2 },
            { key: `${iconStr}_001.png`, color: col1 },
            { key: `${iconStr}_extra_001.png`, color: WHITE },
        ];
        for (const { key, color } of layers) {
            const fr = frames[key];
            if (!fr)
                continue;
            drawLayer(cropAndTint(atlasImg, fr, color), fr, cx + fr.ox * pxScale, cy - fr.oy * pxScale);
        }
    }
    else {
        const anim = await getRobotAnims();
        const idleFrame = anim?.animations?.[pixiForm]?.idle?.frames?.[0] || [];
        const byZ = [...idleFrame].sort((a, b) => a.z - b.z);
        if (showGlow) {
            for (const part of byZ) {
                const fr = frames[`${iconStr}_${String(part.part).padStart(2, '0')}_glow_001.png`];
                if (!fr)
                    continue;
                drawLayer(cropAndTint(atlasImg, fr, glowCol), fr, cx + part.x * 4 * pxScale, cy - part.y * 4 * pxScale, part.rotation || 0, part.flipped ? -1 : 1, 1);
            }
        }
        for (const part of byZ) {
            const pId = String(part.part).padStart(2, '0');
            const px = cx + part.x * 4 * pxScale;
            const py = cy - part.y * 4 * pxScale;
            const sx = part.flipped ? -1 : 1;
            for (const [suffix, color] of [['_2_001.png', col2], ['_001.png', col1], ['_extra_001.png', WHITE]]) {
                const fr = frames[`${iconStr}_${pId}${suffix}`];
                if (!fr)
                    continue;
                drawLayer(cropAndTint(atlasImg, fr, color), fr, px, py, part.rotation || 0, sx, 1);
            }
        }
    }
    if (!cropTight)
        return canvas;
    const imgData = ctx.getImageData(0, 0, size, size);
    const bounds = findCropBounds(imgData.data, size, size, 10, 2);
    if (!bounds)
        return canvas;
    const out = createCanvas(bounds.w, bounds.h);
    out.getContext('2d').drawImage(canvas, bounds.x, bounds.y, bounds.w, bounds.h, 0, 0, bounds.w, bounds.h);
    return out;
}
/** Renders a full horizontal GD Icon Kit PNG strip for a GDBrowser profile. */
async function renderIconKitBuffer(profile) {
    const col1 = parseColorRgb(profile.col1RGB, { r: 125, g: 255, b: 0 });
    const col2 = parseColorRgb(profile.col2RGB, { r: 0, g: 255, b: 255 });
    const col3 = profile.colG2RGB ? parseColorRgb(profile.colG2RGB, col2) : null;
    const showGlow = Boolean(profile.glow);
    const forms = Object.keys(PIXI_FORM);
    const rendered = await Promise.all(forms.map((form) => renderIcon(form, Number(profile[PROFILE_ICON_FIELD[form]] ?? 1), col1, col2, 112, showGlow, col3, true).catch(() => null)));
    const valid = rendered.filter(Boolean);
    if (!valid.length)
        return null;
    const pad = 14;
    const gap = 14;
    const cellH = 92;
    const totalW = pad * 2 + valid.reduce((sum, img) => sum + Math.round((img.width / Math.max(1, img.height)) * cellH), 0) + gap * (valid.length - 1);
    const totalH = cellH + pad * 2;
    const strip = createCanvas(Math.max(100, totalW), totalH);
    const sctx = strip.getContext('2d');
    let x = pad;
    for (const img of valid) {
        const w = Math.round((img.width / Math.max(1, img.height)) * cellH);
        sctx.drawImage(img, x, pad, w, cellH);
        x += w + gap;
    }
    return strip.toBuffer('image/png');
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
function drawBMText(ctx, font, text, x, y, scale, align = 'center') {
    let w = 0;
    for (const ch of text) {
        const g = font.chars[ch.charCodeAt(0)];
        if (g)
            w += g.xa * scale;
    }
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
/** Renders the 1900×840 Rateon-style detailed difficulty stats PNG for `/gd profile detailed:true`. */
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
            if (buf)
                faceCache[key] = await loadImage(buf);
        }),
    ]);
    const W = 1900, H = 840, SECGAP = 20, ROW_H = (H - SECGAP) / 2;
    const FACE = 270, GAPX = Math.round(FACE * 0.17), PADY = 10;
    const HDR_S = 0.65, NUM_S = 0.60, PNUM_S = 0.57, HDR_H = Math.round(105 * HDR_S) + 10;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    const fmt = (n) => n.toLocaleString('en-US');
    const hdrStartX = Math.round((W - (6 * FACE + 5 * GAPX)) / 2);
    const hdrClassicCX = hdrStartX + (3 * FACE + 2 * GAPX) / 2 + 150;
    const hdrPlatCX = hdrStartX + 3 * (FACE + GAPX) + (3 * FACE + 2 * GAPX) / 2 - 150;
    const drawRow = (diffs, cTot, pTot, rowY) => {
        const n = diffs.length;
        const startX = Math.round((W - (n * FACE + (n - 1) * GAPX)) / 2);
        if (fonts) {
            drawBMText(ctx, fonts.gold, `Classic: ${fmt(cTot)}`, hdrClassicCX, rowY + PADY + 5, HDR_S);
            drawBMText(ctx, fonts.orange, `Platformer: ${fmt(pTot)}`, hdrPlatCX, rowY + PADY + 5, HDR_S);
        }
        for (let i = 0; i < n; i++) {
            const { key, c, p } = diffs[i];
            const fx = startX + i * (FACE + GAPX);
            const fy = rowY + PADY + HDR_H;
            const fcx = fx + FACE / 2;
            if (faceCache[key])
                ctx.drawImage(faceCache[key], fx, fy, FACE, FACE);
            const numBaseY = Math.round(fy + FACE * 0.52);
            if (fonts) {
                drawBMText(ctx, fonts.gold, fmt(c), fcx, numBaseY, NUM_S);
                drawBMText(ctx, fonts.orange, fmt(p), fcx, numBaseY + Math.round(80 * NUM_S) + 1, PNUM_S);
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
