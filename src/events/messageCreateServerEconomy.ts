// Message rewards and configured random drops for the independent guild economy.
import { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import type { Message, TextChannel } from 'discord.js';
import { randomUUID } from 'node:crypto';
const economy = require('../db/serverEconomy') as typeof import('../db/serverEconomy');
const { guildLanguage, t } = require('../i18n') as { guildLanguage(guildId: string): Promise<string>; t(lang: string, key: string, vars?: Record<string, string | number>): string };
const configCache = new Map<string, { until: number; value: Awaited<ReturnType<typeof economy.getEconomySettings>> }>();
const lastDropAttempt = new Map<string, number>();
const randomInt = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;

async function settingsFor(guildId: string) {
  const hit = configCache.get(guildId);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await economy.getEconomySettings(guildId);
  if (configCache.size > 2000) for (const [id, cached] of configCache) if (cached.until <= Date.now()) configCache.delete(id);
  configCache.set(guildId, { value, until: Date.now() + 45_000 });
  return value;
}

function memberAllowed(message: Message, settings: import('../db/serverEconomy').EconomySettings): boolean {
  if (settings.access.blockedChannelIds.includes(message.channelId)) return false;
  const roles = message.member?.roles.cache.map((role) => role.id).filter((id) => id !== message.guildId) ?? [];
  const configured = settings.access.blockedRoleIds;
  if (settings.access.mode === 'restricted') return configured.some((id) => roles.includes(id));
  return !configured.some((id) => roles.includes(id));
}

async function maybeDrop(message: Message, settings: import('../db/serverEconomy').EconomySettings): Promise<void> {
  const drop = settings.randomDrops;
  if (!drop.enabled || !drop.channelId || drop.channelId !== message.channelId) return;
  const now = Date.now();
  if (now - (lastDropAttempt.get(message.guildId!) ?? 0) < 8000) return;
  lastDropAttempt.set(message.guildId!, now);
  if (Math.random() * 100 >= drop.chance) return;
  const id = randomUUID();
  const amount = randomInt(drop.min, Math.max(drop.min, drop.max));
  if (!await economy.createDrop(message.guildId!, drop.channelId, id, amount, drop.claimSeconds)) return;
  const lang = await guildLanguage(message.guildId!);
  const channel = await message.client.channels.fetch(drop.channelId).catch(() => null);
  if (!channel?.isTextBased() || !('send' in channel)) return;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`server-economy:drop:${id}`).setLabel(t(lang, 'economy.dropClaimButton')).setStyle(ButtonStyle.Success));
  const sent = await (channel as TextChannel).send({ content: t(lang, 'economy.dropMessage', { amount, symbol: settings.currency.symbol }), components: [row] }).catch(() => null);
  if (sent) await economy.setDropMessage(id, sent.id);
}

export const name = Events.MessageCreate;
export async function execute(message: Message): Promise<void> {
  if (!message.guildId || !message.guild || message.author.bot || message.webhookId || !message.member) return;
  const text = message.content.trim();
  if (text.length < 8) return;
  const state = await settingsFor(message.guildId);
  if (!state.enabled || !memberAllowed(message, state.settings)) return;
  const isCommand = await require('./messageCreateCommands').isCommandMessage(message).catch(() => false);
  if (isCommand) return;
  const rule = state.settings.passive.messages;
  if (rule.enabled && Math.random() < .85) await economy.awardPassive(message.guildId, message.author.id, 'messages', randomInt(rule.min, Math.max(rule.min, rule.max))).catch(() => {});
  await maybeDrop(message, state.settings).catch(() => {});
}
