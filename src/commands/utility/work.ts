// A direct /work entry point for the server economy.
import { SlashCommandBuilder } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
const economyCommand = require('./economy') as { execute(interaction: ChatInputCommandInteraction, actionOverride?: string): Promise<void> };

export const registerSlash = true;
export const guildScoped = true;
export const data = new SlashCommandBuilder().setName('work').setDescription('Earn server currency by working');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await economyCommand.execute(interaction, 'work');
}
