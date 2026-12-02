// i18n-ignore-file: per-guild Geometry Dash Hardest List storage (stored in global_stats JSON).
// Written in TypeScript: `npm run build:ts` compiles it over src/db/gdHardest.js.
interface QueryResult { rows: Array<Record<string, unknown>> }
interface Pool { query(sql: string, params?: unknown[]): Promise<QueryResult> }
const { getPrimaryPool } = require('./postgres') as { getPrimaryPool: () => Pool };

export interface HardestEntry {
  id: string;
  level_id: number;
  user_id: string;
  gd_username: string;
  progress_url: string | null;
  screenshot_url: string | null;
  level_name: string;
  level_author: string;
  difficulty: string;
  stars: number;
  coins: number;
  verifiedCoins: boolean;
  epic: boolean;
  legendary: boolean;
  mythic: boolean;
  featured: boolean;
  downloads: number;
  likes: number;
  length: string;
  aredl_rank: number | null;
  submitted_at: number;
}

export interface HardestConfig {
  channelId: string | null;
  logChannelId: string | null;
  topChannelId: string | null;
  topMessageId: string | null;
  entries: HardestEntry[];
  pending: Record<string, HardestEntry & { isUpdate?: boolean }>;
}

const EMPTY_CONFIG: HardestConfig = {
  channelId: null,
  logChannelId: null,
  topChannelId: null,
  topMessageId: null,
  entries: [],
  pending: {},
};

const keyFor = (guildId: string) => `gd_hardest:${guildId}`;

export async function getHardestConfig(guildId: string): Promise<HardestConfig> {
  try {
    const { rows } = await getPrimaryPool().query('select value from global_stats where key = $1', [keyFor(guildId)]);
    const raw = rows[0]?.value;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : (raw && typeof raw === 'object' ? raw : null);
    if (!parsed) return { ...EMPTY_CONFIG, entries: [], pending: {} };
    return {
      channelId: typeof parsed.channelId === 'string' ? parsed.channelId : null,
      logChannelId: typeof parsed.logChannelId === 'string' ? parsed.logChannelId : null,
      topChannelId: typeof parsed.topChannelId === 'string' ? parsed.topChannelId : null,
      topMessageId: typeof parsed.topMessageId === 'string' ? parsed.topMessageId : null,
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      pending: parsed.pending && typeof parsed.pending === 'object' ? parsed.pending : {},
    };
  } catch {
    return { ...EMPTY_CONFIG, entries: [], pending: {} };
  }
}

export async function saveHardestConfig(guildId: string, config: HardestConfig): Promise<void> {
  await getPrimaryPool().query(
    `insert into global_stats (key, value, updated_at) values ($1, $2::jsonb, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [keyFor(guildId), JSON.stringify(config)],
  );
}
