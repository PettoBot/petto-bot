// Pays role salaries from each guild's own economy, guarded by a per-user cooldown in PostgreSQL.
import { Events } from 'discord.js';
import type { Client } from 'discord.js';
const economy = require('../db/serverEconomy') as typeof import('../db/serverEconomy');
const logger = require('../utils/logger') as { info(message: string): void; warn(message: string): void };
let running = false;

export const name = Events.ClientReady;
export const once = true;
export async function execute(client: Client): Promise<void> {
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const guilds = await economy.listGuildSalaries();
      let paid = 0;
      for (const entry of guilds) {
        const guild = client.guilds.cache.get(entry.guildId);
        if (!guild) continue;
        for (const salary of entry.salaries) {
          const role = guild.roles.cache.get(salary.roleId);
          if (!role) continue;
          const members = [...role.members.values()].filter((member) => !member.user.bot).map((member) => member.id);
          for (let start = 0; start < members.length; start += 2500) paid += await economy.payRoleSalary(guild.id, salary.roleId, members.slice(start, start + 2500), salary.amount, salary.interval);
        }
      }
      if (paid) logger.info(`Server economy paid ${paid} role salary/salaries.`);
    } catch (error: any) {
      logger.warn(`Server economy salary job failed: ${error?.message ?? error}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void run(), 15_000).unref?.();
  const timer = setInterval(() => void run(), 60 * 60_000);
  timer.unref?.();
}
