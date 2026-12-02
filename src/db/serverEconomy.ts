// Per-server economy storage. This ledger is separate from Petto's global ceramos economy.
interface QueryResult { rows: Array<Record<string, unknown>>; rowCount?: number | null }
interface Pool { query(sql: string, params?: unknown[]): Promise<QueryResult> }
const { getPrimaryPool } = require('./postgres') as { getPrimaryPool: () => Pool };

export type EconomySettings = {
  currency: { name: string; symbol: string };
  startingWallet: number;
  bank: { enabled: boolean; startingBalance: number; limit: number; depositTax: number; withdrawTax: number; payTax: number; roleLimits: Array<{ roleId: string; limit: number }> };
  resetOnLeave: boolean;
  publicLeaderboard: boolean;
  managerRoleIds: string[];
  logChannelId: string | null;
  maxEarning: { amount: number; interval: 'hour' | 'day' };
  access: { mode: 'restricted' | 'allowed'; blockedRoleIds: string[]; blockedChannelIds: string[] };
  rewards: Record<string, { enabled: boolean; min: number; max: number; cooldownSeconds: number; successChance: number; loseMin: number; loseMax: number }>;
  messages: Record<string, string>;
  presentation: { embeds: boolean; color: string; title: string; footer: string };
  passive: { messages: { enabled: boolean; min: number; max: number; cooldownSeconds: number }; voice: { enabled: boolean; min: number; max: number; intervalSeconds: number }; reactions: { enabled: boolean; min: number; max: number; cooldownSeconds: number }; salaries: Array<{ roleId: string; amount: number; interval: 'day' | 'week' }> };
  games: Record<string, { enabled: boolean; minBet: number; maxBet: number; cooldownSeconds: number }>;
  randomDrops: { enabled: boolean; channelId: string | null; chance: number; min: number; max: number; claimSeconds: number; cooldownSeconds: number };
  ceramosConversion: { enabled: boolean; coinsPerCeramo: number };
};

const SNOWFLAKE = /^\d{15,25}$/;
const clamp = (n: unknown, min: number, max: number, fallback: number) => Number.isFinite(Number(n)) ? Math.max(min, Math.min(max, Math.floor(Number(n)))) : fallback;
const text = (value: unknown, max: number, fallback = '') => String(value ?? fallback).trim().slice(0, max);
const enabledValue = (value: unknown) => value == null || value === '' ? true : value === true || value === 'on' || value === 'true';
const ids = (value: unknown) => Array.isArray(value) ? [...new Set(value.map(String).filter((id) => SNOWFLAKE.test(id)))].slice(0, 100) : [];
const rewardDefaults = Object.freeze({ enabled: true, min: 20, max: 80, cooldownSeconds: 3600, successChance: 65, loseMin: 0, loseMax: 20 });
const gameDefaults = Object.freeze({ enabled: true, minBet: 1, maxBet: 10_000, cooldownSeconds: 5 });

export const DEFAULT_ECONOMY: EconomySettings = {
  currency: { name: 'Coins', symbol: '🪙' }, startingWallet: 100,
  bank: { enabled: true, startingBalance: 0, limit: 100_000, depositTax: 0, withdrawTax: 0, payTax: 0, roleLimits: [] },
  resetOnLeave: false, publicLeaderboard: false, managerRoleIds: [], logChannelId: null,
  maxEarning: { amount: 0, interval: 'day' },
  access: { mode: 'allowed', blockedRoleIds: [], blockedChannelIds: [] },
  rewards: {
    daily: { ...rewardDefaults, min: 100, max: 250, cooldownSeconds: 86_400, successChance: 100, loseMin: 0, loseMax: 0 },
    weekly: { ...rewardDefaults, min: 500, max: 1200, cooldownSeconds: 604_800, successChance: 100, loseMin: 0, loseMax: 0 },
    work: { ...rewardDefaults, min: 20, max: 100, cooldownSeconds: 1800 },
    hustle: { ...rewardDefaults, min: 35, max: 130, cooldownSeconds: 1200 },
    beg: { ...rewardDefaults, min: 1, max: 50, cooldownSeconds: 600 },
    crime: { ...rewardDefaults, min: 30, max: 180, cooldownSeconds: 3600, successChance: 55, loseMin: 10, loseMax: 80 },
    rob: { ...rewardDefaults, min: 50, max: 300, cooldownSeconds: 7200, successChance: 45, loseMin: 20, loseMax: 150 },
  },
  messages: {},
  presentation: { embeds: false, color: '#5865F2', title: 'Server economy', footer: '' },
  passive: { messages: { enabled: false, min: 1, max: 4, cooldownSeconds: 60 }, voice: { enabled: false, min: 1, max: 3, intervalSeconds: 300 }, reactions: { enabled: false, min: 1, max: 3, cooldownSeconds: 120 }, salaries: [] },
  games: { coinflip: { ...gameDefaults }, slots: { ...gameDefaults }, roulette: { ...gameDefaults }, blackjack: { ...gameDefaults }, lottery: { ...gameDefaults }, cockfight: { ...gameDefaults }, rps: { ...gameDefaults }, tictactoe: { ...gameDefaults } },
  randomDrops: { enabled: false, channelId: null, chance: 1, min: 10, max: 100, claimSeconds: 60, cooldownSeconds: 1800 },
  ceramosConversion: { enabled: false, coinsPerCeramo: 5_000 },
};

function normalizeSettings(input: unknown): EconomySettings {
  const raw = input && typeof input === 'object' ? input as Record<string, any> : {};
  const base = DEFAULT_ECONOMY;
  const currency = raw.currency && typeof raw.currency === 'object' ? raw.currency : {};
  const bank = raw.bank && typeof raw.bank === 'object' ? raw.bank : {};
  const access = raw.access && typeof raw.access === 'object' ? raw.access : {};
  const earning = raw.maxEarning && typeof raw.maxEarning === 'object' ? raw.maxEarning : {};
  const rewards = Object.fromEntries(Object.entries(base.rewards).map(([key, fallback]) => {
    const row = raw.rewards?.[key] && typeof raw.rewards[key] === 'object' ? raw.rewards[key] : {};
    return [key, { enabled: row.enabled !== false, min: clamp(row.min, 0, 1_000_000_000, fallback.min), max: clamp(row.max, 0, 1_000_000_000, fallback.max), cooldownSeconds: clamp(row.cooldownSeconds, 0, 31_536_000, fallback.cooldownSeconds), successChance: clamp(row.successChance, 0, 100, fallback.successChance), loseMin: clamp(row.loseMin, 0, 1_000_000_000, fallback.loseMin), loseMax: clamp(row.loseMax, 0, 1_000_000_000, fallback.loseMax) }];
  }));
  const gameSettings = Object.fromEntries(Object.entries(base.games).map(([key, fallback]) => {
    const row = raw.games?.[key] && typeof raw.games[key] === 'object' ? raw.games[key] : {};
    return [key, { enabled: row.enabled !== false, minBet: clamp(row.minBet, 1, 1_000_000_000, fallback.minBet), maxBet: clamp(row.maxBet, 1, 1_000_000_000, fallback.maxBet), cooldownSeconds: clamp(row.cooldownSeconds, 0, 86400, fallback.cooldownSeconds) }];
  }));
  const passive = raw.passive && typeof raw.passive === 'object' ? raw.passive : {};
  const messages = passive.messages && typeof passive.messages === 'object' ? passive.messages : {};
  const voice = passive.voice && typeof passive.voice === 'object' ? passive.voice : {};
  const reactions = passive.reactions && typeof passive.reactions === 'object' ? passive.reactions : {};
  const drops = raw.randomDrops && typeof raw.randomDrops === 'object' ? raw.randomDrops : {};
  const customMessages = raw.messages && typeof raw.messages === 'object' ? raw.messages : {};
  const presentation = raw.presentation && typeof raw.presentation === 'object' ? raw.presentation : {};
  const ceramosConversion = raw.ceramosConversion && typeof raw.ceramosConversion === 'object' ? raw.ceramosConversion : {};
  return {
    currency: { name: text(currency.name, 32, base.currency.name) || base.currency.name, symbol: text(currency.symbol, 64, base.currency.symbol) || base.currency.symbol },
    startingWallet: clamp(raw.startingWallet, 0, 1_000_000_000, base.startingWallet),
    bank: { enabled: bank.enabled !== false, startingBalance: clamp(bank.startingBalance, 0, 1_000_000_000, 0), limit: clamp(bank.limit, 0, 1_000_000_000_000, 100_000), depositTax: clamp(bank.depositTax, 0, 100, 0), withdrawTax: clamp(bank.withdrawTax, 0, 100, 0), payTax: clamp(bank.payTax, 0, 100, 0), roleLimits: Array.isArray(bank.roleLimits) ? bank.roleLimits.slice(0, 100).map((row: any) => ({ roleId: SNOWFLAKE.test(String(row?.roleId ?? '')) ? String(row.roleId) : '', limit: clamp(row?.limit, 0, 1_000_000_000_000, 0) })).filter((row: any) => row.roleId) : [] },
    resetOnLeave: Boolean(raw.resetOnLeave), publicLeaderboard: Boolean(raw.publicLeaderboard), managerRoleIds: ids(raw.managerRoleIds), logChannelId: SNOWFLAKE.test(String(raw.logChannelId ?? '')) ? String(raw.logChannelId) : null,
    maxEarning: { amount: clamp(earning.amount, 0, 1_000_000_000, 0), interval: earning.interval === 'hour' ? 'hour' : 'day' },
    access: { mode: access.mode === 'restricted' ? 'restricted' : 'allowed', blockedRoleIds: ids(access.blockedRoleIds), blockedChannelIds: ids(access.blockedChannelIds) },
    rewards,
    messages: Object.fromEntries(['balance','deposit','withdraw','cooldown','daily','dailyFailed','weekly','weeklyFailed','work','workFailed','hustle','hustleFailed','beg','begFailed','crime','crimeFailed','rob','robFailed','gameWin','gameLose','gameDraw','purchase','transfer'].map((key) => [key, text(customMessages[key], 2000)]).filter(([, value]) => value)),
    presentation: { embeds: Boolean(presentation.embeds), color: /^#[0-9a-f]{6}$/i.test(String(presentation.color ?? '')) ? String(presentation.color) : base.presentation.color, title: text(presentation.title, 128, base.presentation.title), footer: text(presentation.footer, 2048) },
    passive: { messages: { enabled: Boolean(messages.enabled), min: clamp(messages.min, 0, 1_000_000, 1), max: clamp(messages.max, 0, 1_000_000, 4), cooldownSeconds: clamp(messages.cooldownSeconds, 1, 86400, 60) }, voice: { enabled: Boolean(voice.enabled), min: clamp(voice.min, 0, 1_000_000, 1), max: clamp(voice.max, 0, 1_000_000, 3), intervalSeconds: clamp(voice.intervalSeconds, 60, 86400, 300) }, reactions: { enabled: Boolean(reactions.enabled), min: clamp(reactions.min, 0, 1_000_000, 1), max: clamp(reactions.max, 0, 1_000_000, 3), cooldownSeconds: clamp(reactions.cooldownSeconds, 1, 86400, 120) }, salaries: Array.isArray(passive.salaries) ? passive.salaries.slice(0, 100).map((item: any) => ({ roleId: SNOWFLAKE.test(String(item?.roleId ?? '')) ? String(item.roleId) : '', amount: clamp(item?.amount, 0, 1_000_000_000, 0), interval: item?.interval === 'week' ? 'week' : 'day' })).filter((item: any) => item.roleId && item.amount > 0) : [] },
    games: gameSettings,
    randomDrops: { enabled: Boolean(drops.enabled), channelId: SNOWFLAKE.test(String(drops.channelId ?? '')) ? String(drops.channelId) : null, chance: clamp(drops.chance, 1, 100, 1), min: clamp(drops.min, 0, 1_000_000_000, 10), max: clamp(drops.max, 0, 1_000_000_000, 100), claimSeconds: clamp(drops.claimSeconds, 10, 3600, 60), cooldownSeconds: clamp(drops.cooldownSeconds, 60, 604800, 1800) },
    ceramosConversion: { enabled: Boolean(ceramosConversion.enabled), coinsPerCeramo: clamp(ceramosConversion.coinsPerCeramo, 5_000, 1_000_000_000_000, 5_000) },
  };
}

export async function getEconomy(guildId: string): Promise<{ enabled: boolean; settings: EconomySettings; premium: boolean }> {
  const { rows } = await getPrimaryPool().query('select enabled, settings from server_economy_config where guild_id = $1', [guildId]);
  const premium = await require('./premium').getGuildPremium(guildId).then((plan: any) => Boolean(plan?.active)).catch(() => false);
  return { enabled: Boolean(rows[0]?.enabled), settings: normalizeSettings(rows[0]?.settings), premium };
}

export async function getEconomySettings(guildId: string): Promise<{ enabled: boolean; settings: EconomySettings }> {
  const { rows } = await getPrimaryPool().query('select enabled, settings from server_economy_config where guild_id = $1', [guildId]);
  return { enabled: Boolean(rows[0]?.enabled), settings: normalizeSettings(rows[0]?.settings) };
}

export async function saveEconomy(guildId: string, userId: string, input: unknown): Promise<{ enabled: boolean; settings: EconomySettings }> {
  const raw = input && typeof input === 'object' ? input as Record<string, any> : {};
  const settings = normalizeSettings(raw.settings);
  const premium = await require('./premium').getGuildPremium(guildId).then((plan: any) => Boolean(plan?.active)).catch(() => false);
  const limit = premium ? 100 : 20;
  if (settings.passive.salaries.length > limit || settings.bank.roleLimits.length > limit) throw new Error('economy_capacity_limit');
  const enabled = Boolean(raw.enabled);
  await getPrimaryPool().query(
    `insert into server_economy_config (guild_id, enabled, settings, updated_by, updated_at) values ($1, $2, $3::jsonb, $4, now())
     on conflict (guild_id) do update set enabled = excluded.enabled, settings = excluded.settings, updated_by = excluded.updated_by, updated_at = now()`,
    [guildId, enabled, JSON.stringify(settings), userId],
  );
  return { enabled, settings };
}

export async function listShop(guildId: string): Promise<Array<Record<string, unknown>>> {
  const { rows } = await getPrimaryPool().query('select id, name, description, category, price, role_id, stock, enabled, created_at from server_economy_shop_items where guild_id = $1 order by category asc, id desc limit 500', [guildId]);
  return rows;
}

export async function listCoupons(guildId: string): Promise<Array<Record<string, unknown>>> {
  const { rows } = await getPrimaryPool().query('select id,code,discount_percent,max_uses,used_count,expires_at,enabled from server_economy_coupons where guild_id=$1 order by id desc limit 100', [guildId]);
  return rows;
}

export async function saveCoupon(guildId: string, input: Record<string, unknown>, premium: boolean): Promise<{ ok: boolean; error?: string; coupon?: Record<string, unknown> }> {
  const id = clamp(input.id, 1, Number.MAX_SAFE_INTEGER, 0);
  const code = text(input.code, 24).toUpperCase();
  const discount = clamp(input.discount_percent, 1, 90, 0);
  const maxUses = input.max_uses === '' || input.max_uses == null ? null : clamp(input.max_uses, 1, 1_000_000, 1);
  const expiration = input.expires_at ? new Date(String(input.expires_at)) : null;
  if (!/^[A-Z0-9_-]{3,24}$/.test(code) || !discount || (expiration && !Number.isFinite(expiration.getTime()))) return { ok: false, error: 'invalid_coupon' };
  const pool = getPrimaryPool();
  if (id) {
    const { rows } = await pool.query('update server_economy_coupons set code=$3,discount_percent=$4,max_uses=$5,expires_at=$6,enabled=$7 where guild_id=$1 and id=$2 returning id,code,discount_percent,max_uses,used_count,expires_at,enabled', [guildId, id, code, discount, maxUses, expiration?.toISOString() ?? null, enabledValue(input.enabled)]);
    return rows[0] ? { ok: true, coupon: rows[0] } : { ok: false, error: 'coupon_not_found' };
  }
  const count = await pool.query('select count(*)::int as count from server_economy_coupons where guild_id=$1', [guildId]);
  if (Number(count.rows[0]?.count ?? 0) >= (premium ? 100 : 20)) return { ok: false, error: 'coupon_limit' };
  try {
    const { rows } = await pool.query('insert into server_economy_coupons(guild_id,code,discount_percent,max_uses,expires_at,enabled) values($1,$2,$3,$4,$5,$6) returning id,code,discount_percent,max_uses,used_count,expires_at,enabled', [guildId, code, discount, maxUses, expiration?.toISOString() ?? null, enabledValue(input.enabled)]);
    return { ok: true, coupon: rows[0] };
  } catch (error: any) {
    if (error?.code === '23505') return { ok: false, error: 'duplicate_coupon' };
    throw error;
  }
}

export async function deleteCoupon(guildId: string, idInput: unknown): Promise<boolean> {
  const id = clamp(idInput, 1, Number.MAX_SAFE_INTEGER, 0);
  if (!id) return false;
  const { rowCount } = await getPrimaryPool().query('delete from server_economy_coupons where guild_id=$1 and id=$2', [guildId, id]);
  return Boolean(rowCount);
}

export async function saveShopItem(guildId: string, input: Record<string, unknown>, premium: boolean): Promise<{ ok: boolean; error?: string; item?: Record<string, unknown> }> {
  const id = clamp(input.id, 1, Number.MAX_SAFE_INTEGER, 0);
  const name = text(input.name, 80);
  const description = text(input.description, 300);
  const category = text(input.category, 40, 'General') || 'General';
  const price = clamp(input.price, 1, 1_000_000_000_000, 0);
  const roleId = SNOWFLAKE.test(String(input.role_id ?? '')) ? String(input.role_id) : null;
  const stock = input.stock === '' || input.stock == null ? null : clamp(input.stock, 0, 1_000_000, 0);
  if (!name || !price) return { ok: false, error: 'invalid_item' };
  const pool = getPrimaryPool();
  const categoryCount = await pool.query('select count(distinct category)::int as count from server_economy_shop_items where guild_id=$1 and ($2::bigint=0 or id<>$2)', [guildId, id]);
  const categoryExists = await pool.query('select 1 from server_economy_shop_items where guild_id=$1 and category=$2 limit 1', [guildId, category]);
  if (!categoryExists.rows.length && Number(categoryCount.rows[0]?.count ?? 0) >= (premium ? 100 : 20)) return { ok: false, error: 'category_limit' };
  if (id) {
    const { rows } = await pool.query('update server_economy_shop_items set name=$3, description=$4, category=$5, price=$6, role_id=$7, stock=$8, enabled=$9, updated_at=now() where guild_id=$1 and id=$2 returning id,name,description,category,price,role_id,stock,enabled', [guildId, id, name, description, category, price, roleId, stock, enabledValue(input.enabled)]);
    return rows[0] ? { ok: true, item: rows[0] } : { ok: false, error: 'item_not_found' };
  }
  const count = await pool.query('select count(*)::int as count from server_economy_shop_items where guild_id=$1', [guildId]);
  const limit = premium ? 500 : 100;
  if (Number(count.rows[0]?.count ?? 0) >= limit) return { ok: false, error: 'item_limit' };
  try {
    const { rows } = await pool.query('insert into server_economy_shop_items(guild_id,name,description,category,price,role_id,stock,enabled) values($1,$2,$3,$4,$5,$6,$7,$8) returning id,name,description,category,price,role_id,stock,enabled', [guildId, name, description, category, price, roleId, stock, enabledValue(input.enabled)]);
    return { ok: true, item: rows[0] };
  } catch (error: any) {
    if (error?.code === '23505') return { ok: false, error: 'duplicate_name' };
    throw error;
  }
}

export async function deleteShopItem(guildId: string, idInput: unknown): Promise<boolean> {
  const id = clamp(idInput, 1, Number.MAX_SAFE_INTEGER, 0);
  if (!id) return false;
  const { rowCount } = await getPrimaryPool().query('delete from server_economy_shop_items where guild_id=$1 and id=$2', [guildId, id]);
  return Boolean(rowCount);
}

export async function getBalance(guildId: string, userId: string): Promise<{ wallet: number; bank: number }> {
  const pool = getPrimaryPool();
  await pool.query(`insert into server_economy_balances(guild_id,user_id,wallet,bank)
    select $1,$2,coalesce((settings->>'startingWallet')::bigint,0),coalesce((settings->'bank'->>'startingBalance')::bigint,0)
    from server_economy_config where guild_id=$1 and enabled=true on conflict(guild_id,user_id) do nothing`, [guildId, userId]);
  const { rows } = await pool.query('select wallet, bank from server_economy_balances where guild_id=$1 and user_id=$2', [guildId, userId]);
  return rows[0] ? { wallet: Number(rows[0].wallet), bank: Number(rows[0].bank) } : { wallet: 0, bank: 0 };
}

export async function moveBank(guildId: string, userId: string, amountInput: unknown, kind: 'deposit' | 'withdraw', roleLimit?: number): Promise<{ ok: boolean; wallet?: number; bank?: number; tax?: number }> {
  const amount = clamp(amountInput, 1, 1_000_000_000_000, 0);
  if (!amount) return { ok: false };
  const config = await getEconomy(guildId);
  if (!config.enabled || !config.settings.bank.enabled) return { ok: false };
  const taxRate = kind === 'deposit' ? config.settings.bank.depositTax : config.settings.bank.withdrawTax;
  const fee = Math.floor(amount * taxRate / 100);
  const net = amount - fee;
  const { rows } = await getPrimaryPool().query(
    `with moved as (
       update server_economy_balances set
         wallet=wallet+case when $4='deposit' then -$3 else $5 end,
         bank=bank+case when $4='deposit' then $5 else -$3 end,
         updated_at=now()
       where guild_id=$1 and user_id=$2 and case when $4='deposit' then wallet >= $3 and bank + $5 <= coalesce($6,(select (settings->'bank'->>'limit')::bigint from server_economy_config where guild_id=$1))
         else bank >= $3 end returning wallet,bank),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,delta_bank,reason) select $1,$2,
       case when $4='deposit' then -$3 else $5 end,case when $4='deposit' then $5 else -$3 end,$4 from moved returning id)
     select wallet,bank from moved`, [guildId, userId, amount, kind, net, Number.isFinite(roleLimit) ? Math.max(0, Math.floor(roleLimit!)) : null]);
  return rows[0] ? { ok: true, wallet: Number(rows[0].wallet), bank: Number(rows[0].bank), tax: fee } : { ok: false };
}

export async function playGame(guildId: string, userId: string, game: string, betInput: unknown, payoutInput: unknown): Promise<{ ok: boolean; wallet?: number; retryAt?: string }> {
  const bet = clamp(betInput, 1, 1_000_000_000_000, 0);
  const payout = clamp(payoutInput, 0, 2_000_000_000_000, 0);
  const config = await getEconomy(guildId);
  const rules = config.settings.games[game];
  if (!config.enabled || !rules?.enabled || bet < rules.minBet || bet > rules.maxBet) return { ok: false };
  const delta = payout - bet;
  const { rows } = await getPrimaryPool().query(
    `with cfg as (select settings from server_economy_config where guild_id=$1 and enabled=true),
     ready as (insert into server_economy_cooldowns(guild_id,user_id,action,next_at) select $1,$2,$3,now()+($4::text||' seconds')::interval from cfg
       where exists(select 1 from server_economy_balances where guild_id=$1 and user_id=$2 and wallet >= $5)
         and (coalesce((cfg.settings->'maxEarning'->>'amount')::bigint,0)=0 or $6<=0 or coalesce((select sum(delta_wallet) from server_economy_ledger where guild_id=$1 and user_id=$2 and delta_wallet>0 and (reason in ('daily','weekly','work','hustle','beg','crime','rob','robbery','random_drop') or reason like 'passive:%' or reason like 'salary:%' or reason like 'game:%') and created_at>=now()-case when cfg.settings->'maxEarning'->>'interval'='hour' then interval '1 hour' else interval '1 day' end),0)+$6 <= (cfg.settings->'maxEarning'->>'amount')::bigint)
       on conflict(guild_id,user_id,action) do update set next_at=now()+($4::text||' seconds')::interval where server_economy_cooldowns.next_at<=now() returning 1),
     moved as (update server_economy_balances set wallet=wallet+$6,updated_at=now() where guild_id=$1 and user_id=$2 and wallet >= $5 and exists(select 1 from ready) returning wallet),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $1,$2,$6,'game:'||$3 from moved returning id)
     select wallet from moved where exists(select 1 from ready)`, [guildId, userId, `game:${game}`, rules.cooldownSeconds, bet, delta]);
  if (rows[0]) return { ok: true, wallet: Number(rows[0].wallet) };
  const cooldown = await getPrimaryPool().query('select next_at from server_economy_cooldowns where guild_id=$1 and user_id=$2 and action=$3', [guildId, userId, `game:${game}`]);
  return { ok: false, retryAt: cooldown.rows[0] ? String(cooldown.rows[0].next_at) : undefined };
}

export async function adjustBalance(guildId: string, userId: string, actorId: string, deltaInput: unknown, reasonInput: unknown): Promise<{ ok: boolean; wallet?: number }> {
  const delta = Math.trunc(Number(deltaInput));
  const reason = text(reasonInput, 80, 'staff_adjustment');
  if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000_000_000) return { ok: false };
  const { rows } = await getPrimaryPool().query(
    `with changed as (update server_economy_balances set wallet=wallet+$4,updated_at=now() where guild_id=$1 and user_id=$2 and wallet+$4>=0 returning wallet),
     inserted as (insert into server_economy_balances(guild_id,user_id,wallet) select $1,$2,$4 where $4>0 and not exists(select 1 from changed)
       on conflict(guild_id,user_id) do nothing returning wallet),
     result as (select wallet from changed union all select wallet from inserted),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason,actor_id) select $1,$2,$4,$5,$6 from result returning id)
     select wallet from result`, [guildId, userId, 0, delta, reason, actorId]);
  return rows[0] ? { ok: true, wallet: Number(rows[0].wallet) } : { ok: false };
}

/** Converts server wallet coins into global Ceramos in one atomic statement. */
export async function convertCoinsToCeramos(guildId: string, userId: string, coinsInput?: unknown): Promise<{ ok: boolean; wallet?: number; ceramos?: number; ceramoBalance?: number; coinsSpent?: number; rate?: number }> {
  const coins = coinsInput == null ? null : clamp(coinsInput, 5_000, 1_000_000_000_000, 0);
  if (coinsInput != null && !coins) return { ok: false };
  const { rows } = await getPrimaryPool().query(
    `with cfg as (
       select greatest(coalesce(nullif(settings->'ceramosConversion'->>'coinsPerCeramo','')::bigint,5000),5000) as rate
       from server_economy_config
       where guild_id=$1 and enabled=true and coalesce((settings->'ceramosConversion'->>'enabled')::boolean,false)=true
     ), account as (
       select wallet from server_economy_balances where guild_id=$1 and user_id=$2 for update
     ), requested as (
       select cfg.rate, (least(account.wallet, coalesce($3::bigint,account.wallet)) / cfg.rate)::bigint as ceramos
       from cfg cross join account
     ), debit as (
       update server_economy_balances b set wallet=b.wallet-(r.ceramos*r.rate),updated_at=now()
       from requested r where b.guild_id=$1 and b.user_id=$2 and r.ceramos>0 and b.wallet >= r.ceramos*r.rate
       returning b.wallet,r.rate,r.ceramos,(r.ceramos*r.rate) as coins_spent
     ), credit as (
       insert into ceramos_wallets(user_id,balance) select $2,d.ceramos from debit d
       on conflict(user_id) do update set balance=ceramos_wallets.balance+excluded.balance,updated_at=now()
       returning balance
     ), server_ledger as (
       insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason)
       select $1,$2,-d.coins_spent,'ceramos_conversion' from debit d returning id
     ), ceramos_log as (
       insert into ceramos_ledger(user_id,delta,reason,ref)
       select $2,d.ceramos,'server_conversion',('guild:'||$1||';rate:'||d.rate) from debit d returning id
     )
     select d.wallet,c.balance as ceramo_balance,d.rate,d.ceramos,d.coins_spent
     from debit d cross join credit c`, [guildId, userId, coins]);
  const row = rows[0];
  return row ? { ok: true, wallet: Number(row.wallet), ceramos: Number(row.ceramos), ceramoBalance: Number(row.ceramo_balance), coinsSpent: Number(row.coins_spent), rate: Number(row.rate) } : { ok: false };
}

export async function claimReward(guildId: string, userId: string, key: string, amount: number, cooldownSeconds: number): Promise<{ ok: boolean; wallet?: number; retryAt?: string }> {
  return resolveRiskReward(guildId, userId, key, amount, 0, true, cooldownSeconds);
}

export async function resolveRiskReward(guildId: string, userId: string, action: string, rewardInput: unknown, penaltyInput: unknown, success: boolean, cooldownSeconds: number): Promise<{ ok: boolean; wallet?: number; retryAt?: string }> {
  if (!/^(daily|weekly|work|hustle|beg|crime|rob)$/.test(action)) return { ok: false };
  const reward = clamp(rewardInput, 0, 1_000_000_000, 0);
  const penalty = clamp(penaltyInput, 0, 1_000_000_000, 0);
  const { rows } = await getPrimaryPool().query(
    `with cfg as (select settings from server_economy_config where guild_id=$1 and enabled=true and coalesce((settings->'rewards'->$3->>'enabled')::boolean,true)=true),
     ready as (insert into server_economy_cooldowns(guild_id,user_id,action,next_at) select $1,$2,'reward:'||$3,now()+($6::text||' seconds')::interval from cfg
       where not $7 or coalesce((settings->'maxEarning'->>'amount')::bigint,0)=0 or coalesce((select sum(delta_wallet) from server_economy_ledger where guild_id=$1 and user_id=$2 and delta_wallet>0 and (reason in ('daily','weekly','work','hustle','beg','crime','rob','robbery','random_drop') or reason like 'passive:%' or reason like 'salary:%' or reason like 'game:%') and created_at>=now()-case when settings->'maxEarning'->>'interval'='hour' then interval '1 hour' else interval '1 day' end),0)+$4 <= (settings->'maxEarning'->>'amount')::bigint
       on conflict(guild_id,user_id,action) do update set next_at=now()+($6::text||' seconds')::interval where server_economy_cooldowns.next_at<=now() returning 1),
     earned as (insert into server_economy_balances(guild_id,user_id,wallet,bank) select $1,$2,coalesce((settings->>'startingWallet')::bigint,0)+$4,coalesce((settings->'bank'->>'startingBalance')::bigint,0) from cfg,ready where $7=true
       on conflict(guild_id,user_id) do update set wallet=server_economy_balances.wallet+$4,updated_at=now() returning wallet),
     lost as (update server_economy_balances set wallet=wallet-$5,updated_at=now() where guild_id=$1 and user_id=$2 and $7=false and wallet >= $5 and exists(select 1 from ready) returning wallet),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $1,$2,$4,$3 from earned union all select $1,$2,-$5,$3||'_failed' from lost returning id)
     select wallet from earned union all select wallet from lost`, [guildId, userId, action, reward, penalty, Math.max(0, Math.floor(cooldownSeconds)), success]);
  if (rows[0]) return { ok: true, wallet: Number(rows[0].wallet) };
  const cooldown = await getPrimaryPool().query('select next_at from server_economy_cooldowns where guild_id=$1 and user_id=$2 and action=$3', [guildId, userId, `reward:${action}`]);
  return { ok: false, retryAt: cooldown.rows[0] ? String(cooldown.rows[0].next_at) : undefined };
}

export async function moveMoney(guildId: string, fromUser: string, toUser: string, amountInput: unknown, reason = 'transfer', feePercent = 0): Promise<{ ok: boolean; wallet?: number; fee?: number }> {
  const amount = clamp(amountInput, 1, 1_000_000_000_000, 0);
  if (!amount || fromUser === toUser) return { ok: false };
  const fee = Math.floor(amount * clamp(feePercent, 0, 100, 0) / 100);
  const total = amount + fee;
  const { rows } = await getPrimaryPool().query(
    `with debit as (update server_economy_balances set wallet=wallet-$5,updated_at=now() where guild_id=$1 and user_id=$2 and wallet >= $5 returning user_id),
     credit as (insert into server_economy_balances(guild_id,user_id,wallet) select $1,$3,$4 from debit on conflict(guild_id,user_id) do update set wallet=server_economy_balances.wallet+$4,updated_at=now() returning wallet),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $1,$2,-$5,$6 from debit union all select $1,$3,$4,$6 from credit returning id)
     select wallet from credit`, [guildId, fromUser, toUser, amount, total, reason]);
  return rows[0] ? { ok: true, wallet: Number(rows[0].wallet), fee } : { ok: false };
}

export async function resolveRobbery(guildId: string, thiefId: string, targetId: string, amountInput: unknown, penaltyInput: unknown, success: boolean, cooldownSeconds: number): Promise<{ ok: boolean; wallet?: number; retryAt?: string }> {
  const amount = clamp(amountInput, 1, 1_000_000_000, 1);
  const penalty = clamp(penaltyInput, 0, 1_000_000_000, 0);
  const { rows } = await getPrimaryPool().query(
    `with cfg as (select settings from server_economy_config where guild_id=$1 and enabled=true),
     ready as (insert into server_economy_cooldowns(guild_id,user_id,action,next_at)
       select $1,$2,'reward:rob',now()+($7::text||' seconds')::interval from cfg where not $6 or coalesce((settings->'maxEarning'->>'amount')::bigint,0)=0 or coalesce((select sum(delta_wallet) from server_economy_ledger where guild_id=$1 and user_id=$2 and delta_wallet>0 and (reason in ('daily','weekly','work','hustle','beg','crime','rob','robbery','random_drop') or reason like 'passive:%' or reason like 'salary:%' or reason like 'game:%') and created_at>=now()-case when settings->'maxEarning'->>'interval'='hour' then interval '1 hour' else interval '1 day' end),0)+$3 <= (settings->'maxEarning'->>'amount')::bigint
       on conflict(guild_id,user_id,action) do update set next_at=now()+($7::text||' seconds')::interval where server_economy_cooldowns.next_at<=now() returning 1),
     victim as (update server_economy_balances set wallet=wallet-$3,updated_at=now() where guild_id=$1 and user_id=$4 and $6=true and wallet >= $3 and exists(select 1 from ready) returning wallet),
     stolen as (insert into server_economy_balances(guild_id,user_id,wallet) select $1,$2,$3 from victim on conflict(guild_id,user_id) do update set wallet=server_economy_balances.wallet+$3,updated_at=now() returning wallet),
     penalty as (update server_economy_balances set wallet=wallet-$5,updated_at=now() where guild_id=$1 and user_id=$2 and $6=false and wallet >= $5 and exists(select 1 from ready) returning wallet),
     logs as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $1,$4,-$3,'robbery' from victim union all select $1,$2,$3,'robbery' from stolen union all select $1,$2,-$5,'robbery_failed' from penalty returning id)
     select wallet from stolen union all select wallet from penalty`, [guildId, thiefId, amount, targetId, penalty, success, Math.max(0, Math.floor(cooldownSeconds))]);
  if (rows[0]) return { ok: true, wallet: Number(rows[0].wallet) };
  const cooldown = await getPrimaryPool().query("select next_at from server_economy_cooldowns where guild_id=$1 and user_id=$2 and action='reward:rob'", [guildId, thiefId]);
  return { ok: false, retryAt: cooldown.rows[0] ? String(cooldown.rows[0].next_at) : undefined };
}

export async function recentLedger(guildId: string, userId?: string): Promise<Array<Record<string, unknown>>> {
  const premium = await require('./premium').getGuildPremium(guildId).then((plan: any) => Boolean(plan?.active)).catch(() => false);
  const days = premium ? 365 : 30;
  const { rows } = userId
    ? await getPrimaryPool().query("select user_id,delta_wallet,delta_bank,reason,created_at from server_economy_ledger where guild_id=$1 and user_id=$2 and created_at>=now()-($3::text||' days')::interval order by id desc limit 100", [guildId, userId, days])
    : await getPrimaryPool().query("select user_id,delta_wallet,delta_bank,reason,created_at from server_economy_ledger where guild_id=$1 and created_at>=now()-($2::text||' days')::interval order by id desc limit 100", [guildId, days]);
  return rows;
}

export async function leaderboard(guildId: string): Promise<Array<Record<string, unknown>>> {
  const { rows } = await getPrimaryPool().query('select user_id,wallet,bank,(wallet+bank) as total from server_economy_balances where guild_id=$1 and wallet+bank>0 order by wallet+bank desc,user_id asc limit 100', [guildId]);
  return rows;
}

export async function awardPassive(guildId: string, userId: string, kind: 'messages' | 'voice' | 'reactions', amountInput: unknown): Promise<{ ok: boolean; wallet?: number }> {
  const amount = clamp(amountInput, 0, 1_000_000_000, 0);
  const config = await getEconomySettings(guildId);
  const rule = config.settings.passive[kind];
  if (!config.enabled || !rule.enabled || amount <= 0) return { ok: false };
  const interval = config.settings.maxEarning.interval === 'hour' ? '1 hour' : '1 day';
  const cooldown = kind === 'messages' ? config.settings.passive.messages.cooldownSeconds : kind === 'voice' ? config.settings.passive.voice.intervalSeconds : config.settings.passive.reactions.cooldownSeconds;
  const { rows } = await getPrimaryPool().query(
    `with cfg as (select settings from server_economy_config where guild_id=$1 and enabled=true),
     ready as (insert into server_economy_cooldowns(guild_id,user_id,action,next_at)
       select $1,$2,$3,now()+($4::text||' seconds')::interval from cfg
       where coalesce((settings->'maxEarning'->>'amount')::bigint,0)=0 or
         coalesce((select sum(delta_wallet) from server_economy_ledger where guild_id=$1 and user_id=$2 and delta_wallet>0 and (reason in ('daily','weekly','work','hustle','beg','crime','rob','robbery','random_drop') or reason like 'passive:%' or reason like 'salary:%' or reason like 'game:%') and created_at>=now()-$5::interval),0)+$6<=coalesce((settings->'maxEarning'->>'amount')::bigint,0)
       on conflict(guild_id,user_id,action) do update set next_at=now()+($4::text||' seconds')::interval where server_economy_cooldowns.next_at<=now() returning 1),
     moved as (insert into server_economy_balances(guild_id,user_id,wallet,bank)
       select $1,$2,coalesce((settings->>'startingWallet')::bigint,0)+$6,coalesce((settings->'bank'->>'startingBalance')::bigint,0) from cfg,ready
       on conflict(guild_id,user_id) do update set wallet=server_economy_balances.wallet+$6,updated_at=now() returning wallet),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $1,$2,$6,'passive:'||$3 from moved returning id)
     select wallet from moved`, [guildId, userId, `passive:${kind}`, cooldown, interval, amount]);
  return rows[0] ? { ok: true, wallet: Number(rows[0].wallet) } : { ok: false };
}

export async function payRoleSalary(guildId: string, roleId: string, userIds: string[], amountInput: unknown, interval: 'day' | 'week'): Promise<number> {
  const amount = clamp(amountInput, 1, 1_000_000_000, 0);
  const uniqueUsers = [...new Set(userIds.filter((id) => SNOWFLAKE.test(id)))].slice(0, 5000);
  if (!amount || !uniqueUsers.length) return 0;
  const cooldownSeconds = interval === 'week' ? 604_800 : 86_400;
  const { rows } = await getPrimaryPool().query(
    `with cfg as (select settings from server_economy_config where guild_id=$1 and enabled=true),
     recipients as (select unnest($4::text[]) as user_id),
     ready as (insert into server_economy_cooldowns(guild_id,user_id,action,next_at)
       select $1,r.user_id,'salary:'||$2,now()+($5::text||' seconds')::interval from recipients r,cfg
       where coalesce((cfg.settings->'maxEarning'->>'amount')::bigint,0)=0 or coalesce((select sum(delta_wallet) from server_economy_ledger where guild_id=$1 and user_id=r.user_id and delta_wallet>0 and (reason in ('daily','weekly','work','hustle','beg','crime','rob','robbery','random_drop') or reason like 'passive:%' or reason like 'salary:%' or reason like 'game:%') and created_at>=now()-case when cfg.settings->'maxEarning'->>'interval'='hour' then interval '1 hour' else interval '1 day' end),0)+$3 <= (cfg.settings->'maxEarning'->>'amount')::bigint
       on conflict(guild_id,user_id,action) do update set next_at=now()+($5::text||' seconds')::interval where server_economy_cooldowns.next_at<=now() returning user_id),
     paid as (insert into server_economy_balances(guild_id,user_id,wallet,bank)
       select $1,r.user_id,coalesce((cfg.settings->>'startingWallet')::bigint,0)+$3,coalesce((cfg.settings->'bank'->>'startingBalance')::bigint,0) from ready r,cfg
       on conflict(guild_id,user_id) do update set wallet=server_economy_balances.wallet+$3,updated_at=now() returning user_id),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $1,user_id,$3,'salary:'||$2 from paid returning id)
     select count(*)::int as paid from paid`, [guildId, roleId, amount, uniqueUsers, cooldownSeconds]);
  return Number(rows[0]?.paid ?? 0);
}

export async function listGuildSalaries(): Promise<Array<{ guildId: string; salaries: EconomySettings['passive']['salaries'] }>> {
  const { rows } = await getPrimaryPool().query("select guild_id,settings from server_economy_config where enabled=true and jsonb_typeof(settings->'passive'->'salaries')='array' and jsonb_array_length(settings->'passive'->'salaries')>0");
  return rows.map((row) => ({ guildId: String(row.guild_id), salaries: normalizeSettings(row.settings).passive.salaries }));
}

export async function createDrop(guildId: string, channelId: string, dropId: string, amount: number, claimSeconds: number): Promise<boolean> {
  const { rows } = await getPrimaryPool().query(
    `with ready as (insert into server_economy_cooldowns(guild_id,user_id,action,next_at) values($1,'server','random_drop',now()+($5::text||' seconds')::interval)
       on conflict(guild_id,user_id,action) do update set next_at=now()+($5::text||' seconds')::interval where server_economy_cooldowns.next_at<=now() returning 1),
     made as (insert into server_economy_drops(id,guild_id,channel_id,amount,expires_at) select $2,$1,$3,$4,now()+($6::text||' seconds')::interval from ready returning id)
     select id from made`, [guildId, dropId, channelId, amount, 1800, claimSeconds]);
  return Boolean(rows[0]);
}

export async function setDropMessage(dropId: string, messageId: string): Promise<void> {
  await getPrimaryPool().query('update server_economy_drops set message_id=$2 where id=$1 and claimed_by is null', [dropId, messageId]);
}

export async function claimDrop(guildId: string, userId: string, dropId: string): Promise<{ ok: boolean; amount?: number }> {
  const { rows } = await getPrimaryPool().query(
    `with cfg as (select settings from server_economy_config where guild_id=$3 and enabled=true),
     claimed as (update server_economy_drops set claimed_by=$2,claimed_at=now() where id=$1 and guild_id=$3 and claimed_by is null and expires_at>now() and exists(select 1 from cfg c where coalesce((c.settings->'maxEarning'->>'amount')::bigint,0)=0 or coalesce((select sum(delta_wallet) from server_economy_ledger where guild_id=$3 and user_id=$2 and delta_wallet>0 and (reason in ('daily','weekly','work','hustle','beg','crime','rob','robbery','random_drop') or reason like 'passive:%' or reason like 'salary:%' or reason like 'game:%') and created_at>=now()-case when c.settings->'maxEarning'->>'interval'='hour' then interval '1 hour' else interval '1 day' end),0)+server_economy_drops.amount <= (c.settings->'maxEarning'->>'amount')::bigint) returning amount),
     moved as (insert into server_economy_balances(guild_id,user_id,wallet,bank) select $3,$2,coalesce((settings->>'startingWallet')::bigint,0)+claimed.amount,coalesce((settings->'bank'->>'startingBalance')::bigint,0) from cfg,claimed
       on conflict(guild_id,user_id) do update set wallet=server_economy_balances.wallet+excluded.wallet-coalesce((select (settings->>'startingWallet')::bigint from cfg),0),updated_at=now() returning wallet),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $3,$2,amount,'random_drop' from claimed returning id)
     select amount from claimed where exists(select 1 from moved)`, [dropId, userId, guildId]);
  return rows[0] ? { ok: true, amount: Number(rows[0].amount) } : { ok: false };
}

export async function memberLeft(guildId: string, userId: string): Promise<void> {
  const { rows } = await getPrimaryPool().query('select settings from server_economy_config where guild_id=$1 and enabled=true', [guildId]);
  if (!rows[0] || !normalizeSettings(rows[0].settings).resetOnLeave) return;
  await getPrimaryPool().query('delete from server_economy_balances where guild_id=$1 and user_id=$2', [guildId, userId]);
  await getPrimaryPool().query('delete from server_economy_inventory where guild_id=$1 and user_id=$2', [guildId, userId]);
}

export async function purchaseShopItem(guildId: string, userId: string, idInput: unknown, couponInput = ''): Promise<{ ok: boolean; error?: string; item?: Record<string, unknown>; wallet?: number; discount?: number }> {
  const id = clamp(idInput, 1, Number.MAX_SAFE_INTEGER, 0);
  if (!id) return { ok: false, error: 'invalid_item' };
  const couponCode = text(couponInput, 24).toUpperCase();
  const { rows } = await getPrimaryPool().query(
    `with item as (select id,name,price,stock,role_id from server_economy_shop_items where guild_id=$1 and id=$3 and enabled=true and (stock is null or stock>0) for update),
     account as (select wallet from server_economy_balances where guild_id=$1 and user_id=$2 for update),
     coupon_candidate as (select c.id,c.discount_percent from server_economy_coupons c where c.guild_id=$1 and c.code=$4 and c.enabled=true and (c.expires_at is null or c.expires_at>now()) and (c.max_uses is null or c.used_count<c.max_uses) and not exists(select 1 from server_economy_coupon_uses u where u.guild_id=$1 and u.coupon_id=c.id and u.user_id=$2) for update),
     coupon_reserved as (update server_economy_coupons c set used_count=c.used_count+1 from coupon_candidate cc,item i,account a where c.id=cc.id and a.wallet>=i.price-floor(i.price*cc.discount_percent/100.0) and $4<>'' returning c.id,c.discount_percent),
     debit as (update server_economy_balances b set wallet=b.wallet-(i.price-floor(i.price*coalesce(c.discount_percent,0)/100.0)),updated_at=now() from item i,account a left join coupon_reserved c on true
       where b.guild_id=$1 and b.user_id=$2 and a.wallet>=i.price-floor(i.price*coalesce(c.discount_percent,0)/100.0) and ($4='' or c.id is not null)
       returning b.wallet,i.id,i.name,i.price-floor(i.price*coalesce(c.discount_percent,0)/100.0) as spent,i.price,i.role_id,c.id as coupon_id),
     stock as (update server_economy_shop_items s set stock=s.stock-1,updated_at=now() from debit d where s.id=d.id and s.stock is not null and s.stock>0 returning s.id),
     inv as (insert into server_economy_inventory(guild_id,user_id,item_id,quantity) select $1,$2,d.id,1 from debit d where (select stock from item) is null or exists(select 1 from stock) on conflict(guild_id,user_id,item_id) do update set quantity=server_economy_inventory.quantity+1,purchased_at=now() returning item_id),
     coupon_use as (insert into server_economy_coupon_uses(guild_id,coupon_id,user_id) select $1,coupon_id,$2 from debit where coupon_id is not null and exists(select 1 from inv) returning coupon_id),
     ledger as (insert into server_economy_ledger(guild_id,user_id,delta_wallet,reason) select $1,$2,-spent,'shop_purchase:'||id from debit where exists(select 1 from inv) returning id)
     select d.wallet,d.id,d.name,d.spent as price,d.role_id,d.price-d.spent as discount from debit d where exists(select 1 from inv)`, [guildId, userId, id, couponCode]);
  if (rows[0]) return { ok: true, item: rows[0], wallet: Number(rows[0].wallet), discount: Number(rows[0].discount) };
  return { ok: false, error: couponCode ? 'coupon_or_purchase_invalid' : 'purchase_failed' };
}
