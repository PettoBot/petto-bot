"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerGlobalLeaderboardRoutes = registerGlobalLeaderboardRoutes;
// Global user leaderboards and their personal visibility setting.
// Written in TypeScript: `npm run build:ts` compiles it over web/globalLeaderboard.js.
const globalLeveling_1 = require("../db/globalLeveling");
const SNOWFLAKE = /^\d{15,25}$/;
const PAGE_SIZE = 25;
const profileCache = new Map();
async function profileOf(client, row) {
    if (row.name && row.avatar && row.username)
        return row;
    const now = Date.now();
    const cached = profileCache.get(row.userId);
    if (cached && cached.until > now) {
        const profile = cached.pending ? await cached.pending : cached;
        return { ...row, name: row.name ?? profile.name, username: row.username ?? profile.username, avatar: row.avatar ?? profile.avatar };
    }
    const pending = (async () => {
        try {
            const user = client.users.cache.get(row.userId) ?? await client.users.fetch(row.userId);
            return { name: user.globalName ?? user.username, username: user.username, avatar: user.displayAvatarURL({ extension: 'png', size: 128 }) };
        }
        catch {
            return { name: row.userId, username: row.userId, avatar: null };
        }
    })();
    profileCache.set(row.userId, { until: now + 10 * 60_000, name: row.userId, username: row.userId, avatar: null, pending });
    const profile = await pending;
    profileCache.set(row.userId, { ...profile, until: Date.now() + 10 * 60_000 });
    if (profileCache.size > 10_000)
        for (const [id, entry] of profileCache)
            if (entry.until <= Date.now())
                profileCache.delete(id);
    return { ...row, name: row.name ?? profile.name, username: row.username ?? profile.username, avatar: row.avatar ?? profile.avatar };
}
async function withProfiles(client, rows) {
    const output = [];
    for (let start = 0; start < rows.length; start += 5) {
        output.push(...await Promise.all(rows.slice(start, start + 5).map((row) => profileOf(client, row))));
    }
    return output;
}
function validUserId(value) {
    const userId = String(value ?? '');
    return SNOWFLAKE.test(userId) ? userId : null;
}
function registerGlobalLeaderboardRoutes(app, { isAuthorized, limiter, client }) {
    const middleware = limiter ? [limiter] : [];
    app.post('/api/public/global-leaderboard', ...middleware, async (req, res) => {
        if (!isAuthorized(req))
            return res.status(401).json({ ok: false, error: 'unauthorized' });
        const userId = validUserId(req.body?.userId);
        const board = req.body?.board === 'richest' ? 'richest' : req.body?.board === 'xp' ? 'xp' : null;
        if (!userId || !board)
            return res.status(400).json({ ok: false, error: 'invalid_request' });
        try {
            const page = Math.max(1, Math.min(4, Math.floor(Number(req.body?.page)) || 1));
            const result = board === 'xp' ? await (0, globalLeveling_1.globalXpBoard)(page, userId) : await (0, globalLeveling_1.richestBoard)(page, userId);
            result.rows = await withProfiles(client, result.rows);
            result.topThree = await withProfiles(client, result.topThree);
            res.set('Cache-Control', 'private, max-age=30');
            return res.json({ ok: true, board, page, pageSize: PAGE_SIZE, ...result });
        }
        catch (error) {
            const logger = require('../utils/logger');
            logger.error(`Global ${board} leaderboard failed:`, error);
            return res.status(500).json({ ok: false, error: 'leaderboard_failed' });
        }
    });
    app.post('/api/dashboard/global-leaderboard/privacy', ...middleware, async (req, res) => {
        if (!isAuthorized(req))
            return res.status(401).json({ ok: false, error: 'unauthorized' });
        const userId = validUserId(req.body?.userId);
        if (!userId)
            return res.status(400).json({ ok: false, error: 'invalid_user' });
        try {
            if (typeof req.body?.visible === 'boolean')
                await (0, globalLeveling_1.setLeaderboardVisibility)(userId, req.body.visible);
            return res.json({ ok: true, visible: await (0, globalLeveling_1.getLeaderboardVisibility)(userId) });
        }
        catch (error) {
            const logger = require('../utils/logger');
            logger.error('Global leaderboard privacy setting failed:', error);
            return res.status(500).json({ ok: false, error: 'privacy_failed' });
        }
    });
}
