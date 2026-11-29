// Applies each server's Reset on Leave option without affecting the account-wide currency.
import { Events } from 'discord.js';
import type { GuildMember } from 'discord.js';
const economy = require('../db/serverEconomy') as typeof import('../db/serverEconomy');
export const name = Events.GuildMemberRemove;
export async function execute(member: GuildMember): Promise<void> {
  if (member.user.bot) return;
  await economy.memberLeft(member.guild.id, member.id);
}
