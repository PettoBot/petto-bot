// i18n-ignore-file: PostgreSQL storage for Geometry Dash automatic notifications (Rated, Daily, Weekly, Event).
// Written in TypeScript: `npm run build:ts` compiles it over src/db/gdNotify.js.
const { getPrimaryPool } = require('./postgres') as {
  getPrimaryPool(): { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };
};

export type GdNotifyKind = 'rated' | 'daily' | 'weekly' | 'event';

export interface GdNotifyGuildConfig {
  guildId: string;
  ratedChannelId: string | null;
  ratedRoleId: string | null;
  dailyChannelId: string | null;
  dailyRoleId: string | null;
  weeklyChannelId: string | null;
  weeklyRoleId: string | null;
  eventChannelId: string | null;
  eventRoleId: string | null;
  showBanner: boolean;
  showDescription: boolean;
  showButtons: boolean;
}

let ready = false;
async function ensureTables(): Promise<void> {
  if (ready) return;
  const pool = getPrimaryPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gd_notify_config (
      guild_id          TEXT PRIMARY KEY,
      rated_channel_id  TEXT,
      rated_role_id     TEXT,
      daily_channel_id  TEXT,
      daily_role_id     TEXT,
      weekly_channel_id TEXT,
      weekly_role_id    TEXT,
      event_channel_id  TEXT,
      event_role_id     TEXT,
      show_banner       BOOLEAN NOT NULL DEFAULT TRUE,
      show_description  BOOLEAN NOT NULL DEFAULT FALSE,
      show_buttons      BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE gd_notify_config ADD COLUMN IF NOT EXISTS show_banner BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE gd_notify_config ADD COLUMN IF NOT EXISTS show_description BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE gd_notify_config ADD COLUMN IF NOT EXISTS show_buttons BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS gd_notify_state (
      kind       TEXT PRIMARY KEY,
      last_key   TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  ready = true;
}

function emptyConfig(guildId: string): GdNotifyGuildConfig {
  return {
    guildId: String(guildId),
    ratedChannelId: null, ratedRoleId: null,
    dailyChannelId: null, dailyRoleId: null,
    weeklyChannelId: null, weeklyRoleId: null,
    eventChannelId: null, eventRoleId: null,
    showBanner: true,
    showDescription: false,
    showButtons: false,
  };
}

function mapRow(r: any): GdNotifyGuildConfig {
  return {
    guildId: String(r.guild_id),
    ratedChannelId: r.rated_channel_id || null,
    ratedRoleId: r.rated_role_id || null,
    dailyChannelId: r.daily_channel_id || null,
    dailyRoleId: r.daily_role_id || null,
    weeklyChannelId: r.weekly_channel_id || null,
    weeklyRoleId: r.weekly_role_id || null,
    eventChannelId: r.event_channel_id || null,
    eventRoleId: r.event_role_id || null,
    showBanner: r.show_banner !== false,
    showDescription: Boolean(r.show_description),
    showButtons: Boolean(r.show_buttons),
  };
}

export async function getNotifyConfig(guildId: string): Promise<GdNotifyGuildConfig> {
  await ensureTables();
  const { rows } = await getPrimaryPool().query('SELECT * FROM gd_notify_config WHERE guild_id = $1', [String(guildId)]);
  return rows[0] ? mapRow(rows[0]) : emptyConfig(guildId);
}

export async function saveNotifyConfig(guildId: string, cfg: Partial<GdNotifyGuildConfig>): Promise<GdNotifyGuildConfig> {
  await ensureTables();
  const cur = await getNotifyConfig(guildId);
  const next: GdNotifyGuildConfig = { ...cur, ...cfg, guildId: String(guildId) };
  await getPrimaryPool().query(
    `INSERT INTO gd_notify_config (
       guild_id, rated_channel_id, rated_role_id, daily_channel_id, daily_role_id,
       weekly_channel_id, weekly_role_id, event_channel_id, event_role_id,
       show_banner, show_description, show_buttons, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
     ON CONFLICT (guild_id) DO UPDATE SET
       rated_channel_id  = EXCLUDED.rated_channel_id,
       rated_role_id     = EXCLUDED.rated_role_id,
       daily_channel_id  = EXCLUDED.daily_channel_id,
       daily_role_id     = EXCLUDED.daily_role_id,
       weekly_channel_id = EXCLUDED.weekly_channel_id,
       weekly_role_id    = EXCLUDED.weekly_role_id,
       event_channel_id  = EXCLUDED.event_channel_id,
       event_role_id     = EXCLUDED.event_role_id,
       show_banner       = EXCLUDED.show_banner,
       show_description  = EXCLUDED.show_description,
       show_buttons      = EXCLUDED.show_buttons,
       updated_at        = NOW()`,
    [
      next.guildId,
      next.ratedChannelId, next.ratedRoleId,
      next.dailyChannelId, next.dailyRoleId,
      next.weeklyChannelId, next.weeklyRoleId,
      next.eventChannelId, next.eventRoleId,
      next.showBanner, next.showDescription, next.showButtons,
    ],
  );
  return next;
}

export async function listSubscribedGuilds(kind: GdNotifyKind): Promise<Array<{
  guildId: string;
  channelId: string;
  roleId: string | null;
  showBanner: boolean;
  showDescription: boolean;
  showButtons: boolean;
}>> {
  await ensureTables();
  const colCh = `${kind}_channel_id`;
  const colRole = `${kind}_role_id`;
  const { rows } = await getPrimaryPool().query(
    `SELECT guild_id, ${colCh} AS channel_id, ${colRole} AS role_id, show_banner, show_description, show_buttons
     FROM gd_notify_config WHERE ${colCh} IS NOT NULL`,
  );
  return rows.map((r: any) => ({
    guildId: String(r.guild_id),
    channelId: String(r.channel_id),
    roleId: r.role_id ? String(r.role_id) : null,
    showBanner: r.show_banner !== false,
    showDescription: Boolean(r.show_description),
    showButtons: Boolean(r.show_buttons),
  }));
}

export async function getLastState(kind: GdNotifyKind): Promise<string | null> {
  await ensureTables();
  const { rows } = await getPrimaryPool().query('SELECT last_key FROM gd_notify_state WHERE kind = $1', [kind]);
  return rows[0]?.last_key ? String(rows[0].last_key) : null;
}

export async function setLastState(kind: GdNotifyKind, lastKey: string): Promise<void> {
  await ensureTables();
  await getPrimaryPool().query(
    `INSERT INTO gd_notify_state (kind, last_key, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (kind) DO UPDATE SET last_key = EXCLUDED.last_key, updated_at = NOW()`,
    [kind, String(lastKey)],
  );
}
