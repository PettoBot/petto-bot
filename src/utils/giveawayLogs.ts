import { EmbedBuilder, WebhookClient } from 'discord.js';

const logger = require('./logger');
const { guildLanguage, t } = require('../i18n');
const getDatabase = () => require('../db/database');

export const GIVEAWAY_LOG_EVENTS = ['created', 'ended', 'rerolled', 'started', 'deleted', 'edited', 'blacklist_added', 'blacklist_removed'] as const;
export type GiveawayLogEvent = (typeof GIVEAWAY_LOG_EVENTS)[number];

interface GiveawayLogSettings {
  guild_id: string;
  event: GiveawayLogEvent;
  enabled: boolean;
  destination_type: 'channel' | 'webhook';
  channel_id: string | null;
  webhook_url: string | null;
  color: number;
}

interface GiveawayLogData {
  prize?: string;
  winners?: number;
  entries?: number;
  winnerIds?: string[];
  hostId?: string;
  channelId?: string;
  messageId?: string | null;
  userId?: string;
  reason?: string;
}

interface CachedSettings {
  expiresAt: number;
  defaultChannelId: string | null;
  settings: Map<GiveawayLogEvent, GiveawayLogSettings>;
}

const cache = new Map<string, CachedSettings>();
const TTL_MS = 3_000;
const labelKeys: Record<GiveawayLogEvent, string> = {
  created: 'giveaways.logs.created',
  ended: 'giveaways.logs.ended',
  rerolled: 'giveaways.logs.rerolled',
  started: 'giveaways.logs.started',
  deleted: 'giveaways.logs.deleted',
  edited: 'giveaways.logs.edited',
  blacklist_added: 'giveaways.logs.blacklistAdded',
  blacklist_removed: 'giveaways.logs.blacklistRemoved',
};

function isWebhookUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (url.hostname === 'discord.com' || url.hostname === 'discordapp.com')
      && url.protocol === 'https:'
      && /^\/api\/webhooks\/\d{15,25}\/[\w.-]{20,}$/.test(url.pathname)
      && !url.search && !url.hash;
  } catch {
    return false;
  }
}

async function readSettings(guildId: string): Promise<CachedSettings> {
  const cached = cache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const database = getDatabase();
  const [defaults, rows] = await Promise.all([
    database.from('giveaway_log_defaults').select('channel_id').eq('guild_id', guildId).maybeSingle(),
    database.from('giveaway_log_settings').select('*').eq('guild_id', guildId),
  ]);
  if (defaults.error) throw defaults.error;
  if (rows.error) throw rows.error;
  const value: CachedSettings = {
    expiresAt: Date.now() + TTL_MS,
    defaultChannelId: defaults.data?.channel_id ?? null,
    settings: new Map((rows.data ?? []).map((row: GiveawayLogSettings) => [row.event, row] as const)),
  };
  cache.set(guildId, value);
  return value;
}

function makeLogEmbed(event: GiveawayLogEvent, data: GiveawayLogData, guildId: string, color: number, lang: string): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(Number.isInteger(color) && color >= 0 && color <= 0xffffff ? color : 0x5865f2)
    .setTitle(t(lang, labelKeys[event]))
    .setTimestamp();
  if (data.prize) embed.addFields({ name: t(lang, 'giveaways.logs.prize'), value: data.prize.slice(0, 1024), inline: false });
  if (data.winners) embed.addFields({ name: t(lang, 'giveaways.logs.winners'), value: String(data.winners), inline: true });
  if (typeof data.entries === 'number') embed.addFields({ name: t(lang, 'giveaways.logs.entries'), value: String(data.entries), inline: true });
  if (data.winnerIds?.length) embed.addFields({ name: t(lang, 'giveaways.logs.winnerList'), value: data.winnerIds.map((id) => `<@${id}>`).join(', ').slice(0, 1024), inline: false });
  if (data.userId) embed.addFields({ name: t(lang, 'giveaways.logs.member'), value: `<@${data.userId}>`, inline: true });
  if (data.hostId) embed.addFields({ name: t(lang, 'giveaways.logs.createdBy'), value: `<@${data.hostId}>`, inline: true });
  if (data.reason) embed.addFields({ name: t(lang, 'giveaways.logs.reason'), value: data.reason.slice(0, 1024), inline: false });
  if (data.channelId) embed.addFields({ name: t(lang, 'giveaways.logs.channel'), value: `<#${data.channelId}>`, inline: true });
  if (data.messageId && data.channelId) embed.addFields({ name: t(lang, 'giveaways.logs.giveaway'), value: `[${t(lang, 'giveaways.logs.openMessage')}](https://discord.com/channels/${guildId}/${data.channelId}/${data.messageId})`, inline: true });
  return embed;
}

/** Send one configured giveaway event without letting a logging failure disrupt giveaway actions. */
export async function sendGiveawayLog(client: any, guildId: string, event: GiveawayLogEvent, data: GiveawayLogData = {}): Promise<void> {
  try {
    const config = await readSettings(guildId);
    const setting = config.settings.get(event);
    if (!setting?.enabled) return;

    const lang = await guildLanguage(guildId).catch(() => 'en');
    const embed = makeLogEmbed(event, data, guildId, setting.color, lang);
    if (setting.destination_type === 'webhook') {
      if (!isWebhookUrl(setting.webhook_url)) return;
      const webhookPath = new URL(setting.webhook_url).pathname.split('/');
      const webhook = new WebhookClient({ id: webhookPath[3], token: webhookPath[4] });
      try {
        await webhook.send({ embeds: [embed], allowedMentions: { parse: [] } });
      } finally {
        webhook.destroy();
      }
      return;
    }

    const channelId = setting.channel_id || config.defaultChannelId;
    if (!channelId) return;
    const channel = client.channels.cache.get(channelId) ?? await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased?.() || !channel.send) return;
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    logger.error(`Failed to send giveaway ${event} log for guild ${guildId}:`, error);
  }
}
