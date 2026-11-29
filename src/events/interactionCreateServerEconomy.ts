// Claims a single random-drop reward through the atomic server economy ledger.
import { Events, MessageFlags } from 'discord.js';
import type { ButtonInteraction } from 'discord.js';
const economy = require('../db/serverEconomy') as typeof import('../db/serverEconomy');
const { languageOf, t } = require('../i18n') as { languageOf(interaction: unknown): Promise<string>; t(lang: string, key: string, vars?: Record<string, string | number>): string };
export const name = Events.InteractionCreate;
export async function execute(interaction: ButtonInteraction): Promise<void> {
  if (!interaction.isButton() || !interaction.customId.startsWith('server-economy:drop:')) return;
  const lang = await languageOf(interaction);
  const dropId = interaction.customId.slice('server-economy:drop:'.length);
  if (!interaction.guildId || !/^[0-9a-f-]{30,40}$/i.test(dropId)) { await interaction.reply({ content: t(lang, 'economy.dropUnavailable'), flags: MessageFlags.Ephemeral }); return; }
  const result = await economy.claimDrop(interaction.guildId, interaction.user.id, dropId);
  if (!result.ok) { await interaction.reply({ content: t(lang, 'economy.dropClaimed'), flags: MessageFlags.Ephemeral }); return; }
  await interaction.reply({ content: t(lang, 'economy.dropClaimSuccess', { amount: Number(result.amount ?? 0) }), flags: MessageFlags.Ephemeral });
  await interaction.message.edit({ content: t(lang, 'economy.dropClaimNotice', { user: interaction.user.id }), components: [] }).catch(() => {});
}
