"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_PAGE = exports.PAGE_SIZE = exports.GLOBAL_XP_COOLDOWN_MS = void 0;
exports.awardGlobalXp = awardGlobalXp;
exports.getLeaderboardVisibility = getLeaderboardVisibility;
exports.setLeaderboardVisibility = setLeaderboardVisibility;
exports.globalXpBoard = globalXpBoard;
exports.richestBoard = richestBoard;
const { getPrimaryPool } = require('./postgres');
exports.GLOBAL_XP_COOLDOWN_MS = 60_000;
exports.PAGE_SIZE = 25;
exports.MAX_PAGE = 4;
const pageNumber = (page) => Math.max(1, Math.min(exports.MAX_PAGE, Math.floor(Number(page)) || 1));
const asNumber = (value) => Number(value ?? 0);
/** Award global chat XP only when the shared database cooldown has elapsed (also safe across bot shards). */
async function awardGlobalXp(userId, amount, name, username, avatar) {
    const gain = Math.max(0, Math.floor(amount));
    if (!/^\d{15,25}$/.test(userId) || !gain)
        return null;
    const { rows } = await getPrimaryPool().query(`insert into global_level_users (user_id, xp, display_name, username, avatar_url, last_awarded_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (user_id) do update set
       xp = global_level_users.xp + excluded.xp,
       display_name = excluded.display_name,
       username = excluded.username,
       avatar_url = excluded.avatar_url,
       last_awarded_at = now(),
       updated_at = now()
     where global_level_users.last_awarded_at is null
        or global_level_users.last_awarded_at <= now() - interval '60 seconds'
     returning xp`, [userId, gain, name.slice(0, 80), username.slice(0, 32), avatar]);
    return rows[0] ? asNumber(rows[0].xp) : null;
}
async function getLeaderboardVisibility(userId) {
    const { rows } = await getPrimaryPool().query('select show_on_leaderboard from global_level_users where user_id = $1', [userId]);
    return rows[0] ? rows[0].show_on_leaderboard !== false : true;
}
async function setLeaderboardVisibility(userId, visible) {
    await getPrimaryPool().query(`insert into global_level_users (user_id, show_on_leaderboard)
     values ($1, $2)
     on conflict (user_id) do update set show_on_leaderboard = excluded.show_on_leaderboard, updated_at = now()`, [userId, visible]);
}
function totalXpForDefaultLevel(level) {
    if (level <= 0)
        return 0;
    const raw = (level ** 3 + 50 * level ** 2 + 100 * level) * 2.5;
    return Math.round(raw / 50) * 50;
}
function defaultLevel(xp) {
    let level = 0;
    while (level < 1000 && xp >= totalXpForDefaultLevel(level + 1))
        level += 1;
    return level;
}
function levelProgress(xp) {
    const level = defaultLevel(xp);
    const nextLevel = level + 1;
    const levelXpNeeded = totalXpForDefaultLevel(nextLevel) - totalXpForDefaultLevel(level);
    return { level, nextLevel, xpToNextLevel: Math.max(0, totalXpForDefaultLevel(nextLevel) - xp), levelXpCurrent: Math.max(0, xp - totalXpForDefaultLevel(level)), levelXpNeeded };
}
function rowForXp(row) {
    const xp = asNumber(row.xp);
    return { rank: asNumber(row.rank), userId: String(row.user_id), name: row.display_name ? String(row.display_name) : null, username: row.username ? String(row.username) : null, avatar: row.avatar_url ? String(row.avatar_url) : null, xp, level: defaultLevel(xp) };
}
function viewerResult(visible, rank, value, level) {
    return { visible: visible !== false, rank: rank === null || rank === undefined ? null : asNumber(rank), value: asNumber(value), ...(level === undefined ? {} : { level }) };
}
async function globalXpBoard(pageInput, viewerId) {
    const page = pageNumber(pageInput);
    const offset = (page - 1) * exports.PAGE_SIZE;
    const pool = getPrimaryPool();
    const [pageRows, topRows, stats, cutoffRows, topTenRows, viewerRows] = await Promise.all([
        pool.query(`select ranked.* from (
         select user_id, xp, display_name, username, avatar_url, row_number() over (order by xp desc, user_id asc) as rank
         from global_level_users where show_on_leaderboard = true and xp > 0
       ) ranked order by rank limit $1 offset $2`, [exports.PAGE_SIZE, offset]),
        pool.query(`select ranked.* from (
         select user_id, xp, display_name, username, avatar_url, row_number() over (order by xp desc, user_id asc) as rank
         from global_level_users where show_on_leaderboard = true and xp > 0
       ) ranked order by rank limit 3`),
        pool.query(`with ranked as (
         select xp, row_number() over (order by xp desc, user_id asc) as rank
         from global_level_users where show_on_leaderboard = true and xp > 0
       ) select count(*) as total, coalesce(sum(xp), 0) as total_value,
         coalesce(sum(xp) filter (where rank <= 3), 0) as top_three_value from ranked`),
        pool.query(`with ranked as (
         select xp, row_number() over (order by xp desc, user_id asc) as rank
         from global_level_users where show_on_leaderboard = true and xp > 0
       ) select xp from ranked where rank = least(100, (select count(*) from ranked))`),
        pool.query(`with ranked as (
         select xp, row_number() over (order by xp desc, user_id asc) as rank
         from global_level_users where show_on_leaderboard = true and xp > 0
       ) select xp from ranked where rank = least(10, (select count(*) from ranked))`),
        pool.query(`select user_id, xp, show_on_leaderboard from global_level_users where user_id = $1`, [viewerId]),
    ]);
    const viewer = viewerRows.rows[0];
    let viewerRank = null;
    if (viewer && viewer.show_on_leaderboard !== false && asNumber(viewer.xp) > 0) {
        const { rows } = await pool.query(`select count(*) + 1 as rank from global_level_users
       where show_on_leaderboard = true and xp > 0
         and (xp > $1 or (xp = $1 and user_id < $2))`, [viewer.xp, viewerId]);
        viewerRank = asNumber(rows[0]?.rank);
    }
    const stat = stats.rows[0] ?? {};
    const xp = asNumber(viewer?.xp);
    const total = asNumber(stat.total);
    const firstXp = asNumber(topRows.rows[0]?.xp);
    const lastXp = asNumber(cutoffRows.rows[0]?.xp ?? pageRows.rows.at(-1)?.xp);
    const progress = levelProgress(xp);
    return {
        rows: pageRows.rows.map(rowForXp),
        topThree: topRows.rows.map(rowForXp),
        total,
        totalValue: asNumber(stat.total_value),
        topThreeValue: asNumber(stat.top_three_value),
        cutoff: lastXp,
        topTenCutoff: asNumber(topTenRows.rows[0]?.xp ?? lastXp),
        levelRange: { min: defaultLevel(lastXp), max: defaultLevel(firstXp) },
        viewer: { ...viewerResult(viewer?.show_on_leaderboard, viewerRank, xp, progress.level), nextLevel: progress.nextLevel, xpToNextLevel: progress.xpToNextLevel, levelXpCurrent: progress.levelXpCurrent, levelXpNeeded: progress.levelXpNeeded },
    };
}
async function richestBoard(pageInput, viewerId) {
    const page = pageNumber(pageInput);
    const offset = (page - 1) * exports.PAGE_SIZE;
    const pool = getPrimaryPool();
    const [pageRows, topRows, stats, cutoffRows, topTenRows, viewerRows] = await Promise.all([
        pool.query(`select ranked.* from (
         select w.user_id, w.balance, u.display_name, u.username, u.avatar_url,
           row_number() over (order by w.balance desc, w.user_id asc) as rank
         from ceramos_wallets w left join global_level_users u on u.user_id = w.user_id
         where w.balance > 0 and coalesce(u.show_on_leaderboard, true) = true
       ) ranked order by rank limit $1 offset $2`, [exports.PAGE_SIZE, offset]),
        pool.query(`select ranked.* from (
         select w.user_id, w.balance, u.display_name, u.username, u.avatar_url,
           row_number() over (order by w.balance desc, w.user_id asc) as rank
         from ceramos_wallets w left join global_level_users u on u.user_id = w.user_id
         where w.balance > 0 and coalesce(u.show_on_leaderboard, true) = true
       ) ranked order by rank limit 3`),
        pool.query(`with ranked as (
         select w.balance, row_number() over (order by w.balance desc, w.user_id asc) as rank
         from ceramos_wallets w left join global_level_users u on u.user_id = w.user_id
         where w.balance > 0 and coalesce(u.show_on_leaderboard, true) = true
       ) select count(*) as total, coalesce(sum(balance), 0) as total_value,
         coalesce(sum(balance) filter (where rank <= 3), 0) as top_three_value from ranked`),
        pool.query(`with ranked as (
         select w.balance, row_number() over (order by w.balance desc, w.user_id asc) as rank
         from ceramos_wallets w left join global_level_users u on u.user_id = w.user_id
         where w.balance > 0 and coalesce(u.show_on_leaderboard, true) = true
       ) select balance from ranked where rank = least(100, (select count(*) from ranked))`),
        pool.query(`with ranked as (
         select w.balance, row_number() over (order by w.balance desc, w.user_id asc) as rank
         from ceramos_wallets w left join global_level_users u on u.user_id = w.user_id
         where w.balance > 0 and coalesce(u.show_on_leaderboard, true) = true
       ) select balance from ranked where rank = least(10, (select count(*) from ranked))`),
        pool.query(`select w.balance, coalesce(u.show_on_leaderboard, true) as show_on_leaderboard
       from ceramos_wallets w left join global_level_users u on u.user_id = w.user_id where w.user_id = $1`, [viewerId]),
    ]);
    const viewer = viewerRows.rows[0];
    const balance = asNumber(viewer?.balance);
    let viewerRank = null;
    if (viewer?.show_on_leaderboard !== false && balance > 0) {
        const { rows } = await pool.query(`select count(*) + 1 as rank from ceramos_wallets w left join global_level_users u on u.user_id = w.user_id
       where w.balance > 0 and coalesce(u.show_on_leaderboard, true) = true
         and (w.balance > $1 or (w.balance = $1 and w.user_id < $2))`, [balance, viewerId]);
        viewerRank = asNumber(rows[0]?.rank);
    }
    const stat = stats.rows[0] ?? {};
    const total = asNumber(stat.total);
    return {
        rows: pageRows.rows.map((row) => ({ rank: asNumber(row.rank), userId: String(row.user_id), name: row.display_name ? String(row.display_name) : null, username: row.username ? String(row.username) : null, avatar: row.avatar_url ? String(row.avatar_url) : null, balance: asNumber(row.balance) })),
        topThree: topRows.rows.map((row) => ({ rank: asNumber(row.rank), userId: String(row.user_id), name: row.display_name ? String(row.display_name) : null, username: row.username ? String(row.username) : null, avatar: row.avatar_url ? String(row.avatar_url) : null, balance: asNumber(row.balance) })),
        total,
        totalValue: asNumber(stat.total_value),
        topThreeValue: asNumber(stat.top_three_value),
        cutoff: asNumber(cutoffRows.rows[0]?.balance ?? pageRows.rows.at(-1)?.balance),
        topTenCutoff: asNumber(topTenRows.rows[0]?.balance ?? cutoffRows.rows[0]?.balance ?? pageRows.rows.at(-1)?.balance),
        viewer: viewerResult(viewer?.show_on_leaderboard, viewerRank, balance),
    };
}
