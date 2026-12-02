"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getLinkByDiscord = getLinkByDiscord;
exports.getLinkByAccountId = getLinkByAccountId;
exports.saveLink = saveLink;
exports.deleteLink = deleteLink;
// i18n-ignore-file: Geometry Dash verified account links (Discord user <-> GD accountID) for Motor GP1.
// Written in TypeScript: `npm run build:ts` compiles it over src/db/gdLinks.js.
const { getPrimaryPool } = require('./postgres');
let tableReady = false;
async function ensureTable() {
    if (tableReady)
        return;
    const pool = getPrimaryPool();
    await pool.query(`
    CREATE TABLE IF NOT EXISTS gd_account_links (
      discord_user_id TEXT PRIMARY KEY,
      account_id      TEXT NOT NULL UNIQUE,
      player_id       TEXT NOT NULL DEFAULT '',
      gd_username     TEXT NOT NULL,
      linked_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
    tableReady = true;
}
function mapRow(r) {
    return {
        discordUserId: String(r.discord_user_id),
        accountId: String(r.account_id),
        playerId: String(r.player_id || ''),
        gdUsername: String(r.gd_username),
        linkedAt: r.linked_at ? new Date(r.linked_at).toISOString() : new Date().toISOString(),
    };
}
async function getLinkByDiscord(discordUserId) {
    await ensureTable();
    const { rows } = await getPrimaryPool().query('SELECT discord_user_id, account_id, player_id, gd_username, linked_at FROM gd_account_links WHERE discord_user_id = $1', [String(discordUserId)]);
    return rows[0] ? mapRow(rows[0]) : null;
}
async function getLinkByAccountId(accountId) {
    await ensureTable();
    const { rows } = await getPrimaryPool().query('SELECT discord_user_id, account_id, player_id, gd_username, linked_at FROM gd_account_links WHERE account_id = $1', [String(accountId)]);
    return rows[0] ? mapRow(rows[0]) : null;
}
async function saveLink(data) {
    await ensureTable();
    const { rows } = await getPrimaryPool().query(`INSERT INTO gd_account_links (discord_user_id, account_id, player_id, gd_username, linked_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (discord_user_id) DO UPDATE
       SET account_id = EXCLUDED.account_id,
           player_id = EXCLUDED.player_id,
           gd_username = EXCLUDED.gd_username,
           linked_at = NOW()
     RETURNING discord_user_id, account_id, player_id, gd_username, linked_at`, [String(data.discordUserId), String(data.accountId), String(data.playerId || ''), String(data.gdUsername)]);
    return mapRow(rows[0]);
}
async function deleteLink(discordUserId) {
    await ensureTable();
    const res = await getPrimaryPool().query('DELETE FROM gd_account_links WHERE discord_user_id = $1', [String(discordUserId)]);
    return (res.rowCount ?? 0) > 0;
}
