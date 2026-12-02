// Claims a single random-drop reward through the atomic server economy ledger.
import { Events, MessageFlags } from 'discord.js';
import type { ButtonInteraction } from 'discord.js';
const economy = require('../db/serverEconomy') as typeof import('../db/serverEconomy');
export const name = Events.InteractionCreate;
export async function execute(interaction: ButtonInteraction): Promise<void> {
  if (!interaction.isButton() || !interaction.customId.startsWith('server-economy:drop:')) return;
  const dropId = interaction.customId.slice('server-economy:drop:'.length);
  if (!interaction.guildId || !/^[0-9a-f-]{30,40}$/i.test(dropId)) { await interaction.reply({ content: 'This reward is no longer available.', flags: MessageFlags.Ephemeral }); return; }
  const result = await economy.claimDrop(interaction.guildId, interaction.user.id, dropId);
  if (!result.ok) { await interaction.reply({ content: 'This reward was already claimed or has expired.', flags: MessageFlags.Ephemeral }); return; }
  await interaction.reply({ content: `You claimed **${result.amount}** server economy coins.`, flags: MessageFlags.Ephemeral });
  await interaction.message.edit({ content: `This server economy reward was claimed by <@${interaction.user.id}>.`, components: [] }).catch(() => {});
}
