import { SlashCommandBuilder } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';

const economy = require('../commands/utility/economy') as {
  execute(interaction: ChatInputCommandInteraction, actionOverride?: string): Promise<void>;
};

export function serverEconomyCommand(
  name: string,
  action: string,
  description: string,
  configure?: (builder: SlashCommandBuilder) => unknown,
) {
  const data = new SlashCommandBuilder().setName(name).setDescription(description);
  if (configure) configure(data);
  return {
    registerSlash: true,
    guildScoped: true,
    data,
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
      await economy.execute(interaction, action);
    },
  };
}
