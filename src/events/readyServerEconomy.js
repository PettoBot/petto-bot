"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.once = exports.name = void 0;
exports.execute = execute;
// Pays role salaries from each guild's own economy, guarded by a per-user cooldown in PostgreSQL.
const discord_js_1 = require("discord.js");
const economy = require('../db/serverEconomy');
const logger = require('../utils/logger');
let running = false;
exports.name = discord_js_1.Events.ClientReady;
exports.once = true;
async function execute(client) {
    const run = async () => {
        if (running)
            return;
        running = true;
        try {
            const guilds = await economy.listGuildSalaries();
            let paid = 0;
            for (const entry of guilds) {
                const guild = client.guilds.cache.get(entry.guildId);
                if (!guild)
                    continue;
                for (const salary of entry.salaries) {
                    const role = guild.roles.cache.get(salary.roleId);
                    if (!role)
                        continue;
                    const members = [...role.members.values()].filter((member) => !member.user.bot).map((member) => member.id);
                    for (let start = 0; start < members.length; start += 2500)
                        paid += await economy.payRoleSalary(guild.id, salary.roleId, members.slice(start, start + 2500), salary.amount, salary.interval);
                }
            }
            if (paid)
                logger.info(`Server economy paid ${paid} role salary/salaries.`);
        }
        catch (error) {
            logger.warn(`Server economy salary job failed: ${error?.message ?? error}`);
        }
        finally {
            running = false;
        }
    };
    setTimeout(() => void run(), 15_000).unref?.();
    const timer = setInterval(() => void run(), 60 * 60_000);
    timer.unref?.();
}
