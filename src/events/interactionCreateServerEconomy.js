"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.name = void 0;
exports.execute = execute;
// Claims a single random-drop reward through the atomic server economy ledger.
const discord_js_1 = require("discord.js");
const economy = require('../db/serverEconomy');
const { languageOf, t } = require('../i18n');
exports.name = discord_js_1.Events.InteractionCreate;
async function execute(interaction) {
    if (!interaction.isButton() || !interaction.customId.startsWith('server-economy:drop:'))
        return;
    const lang = await languageOf(interaction);
    const dropId = interaction.customId.slice('server-economy:drop:'.length);
    if (!interaction.guildId || !/^[0-9a-f-]{30,40}$/i.test(dropId)) {
        await interaction.reply({ content: t(lang, 'economy.dropUnavailable'), flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    const result = await economy.claimDrop(interaction.guildId, interaction.user.id, dropId);
    if (!result.ok) {
        await interaction.reply({ content: t(lang, 'economy.dropClaimed'), flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    await interaction.reply({ content: t(lang, 'economy.dropClaimSuccess', { amount: Number(result.amount ?? 0) }), flags: discord_js_1.MessageFlags.Ephemeral });
    await interaction.message.edit({ content: t(lang, 'economy.dropClaimNotice', { user: interaction.user.id }), components: [] }).catch(() => { });
}
