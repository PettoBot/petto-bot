"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.data = exports.guildScoped = exports.registerSlash = exports.HARDEST_PREFIX = void 0;
exports.refreshPinnedTop = refreshPinnedTop;
exports.execute = execute;
exports.handleHardestModal = handleHardestModal;
exports.handleHardestButton = handleHardestButton;
// i18n-ignore-file: Geometry Dash Hardest List command & interactive handlers powered by Motor GP1 (Rust WASM).
// Written in TypeScript: `npm run build:ts` compiles it over src/commands/utility/hardest.js.
const discord_js_1 = require("discord.js");
const crypto = require('node:crypto');
const gp = require('../../engines/gp');
const hardestDb = require('../../db/gdHardest');
const gdLinks = require('../../db/gdLinks');
const { EMOJI } = require('../../utils/emojis');
exports.HARDEST_PREFIX = 'hardest_';
const em = gp.gdEmoji;
const PAGE_SIZE = 5;
const DIFF_LABELS = {
    'Extreme Demon': 'EXTREME DEMONS',
    'Insane Demon': 'INSANE DEMONS',
    'Hard Demon': 'HARD DEMONS',
    'Medium Demon': 'MEDIUM DEMONS',
    'Easy Demon': 'EASY DEMONS',
};
const KEY_TO_DIFF = {
    extreme: 'Extreme Demon',
    insane: 'Insane Demon',
    hard: 'Hard Demon',
    medium: 'Medium Demon',
    easy: 'Easy Demon',
};
const LENGTH_ES = {
    Tiny: 'Muy corto', Short: 'Corto', Medium: 'Medio', Long: 'Largo', XL: 'XL', Platformer: 'Platformer',
};
function groupAndSort(entries) {
    const map = new Map();
    for (const e of entries) {
        const existing = map.get(e.level_id);
        const userObj = { user_id: e.user_id, gd_username: e.gd_username, progress_url: e.progress_url, screenshot_url: e.screenshot_url, id: e.id };
        if (!existing)
            map.set(e.level_id, { ...e, users: [userObj] });
        else
            existing.users.push(userObj);
    }
    return [...map.values()].sort((a, b) => gp.compareHardest(a, b));
}
function formatProofLinks(progressUrl, screenshotUrl) {
    const parts = [];
    if (progressUrl)
        parts.push(`[Video](<${progressUrl}>)`);
    if (screenshotUrl)
        parts.push(`[Captura](<${screenshotUrl}>)`);
    return parts.join(' · ') || 'Sin prueba';
}
function fmtCompact(n) {
    const v = Number(n || 0);
    const abs = Math.abs(v);
    if (abs >= 1_000_000)
        return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`.padStart(7);
    if (abs >= 1_000)
        return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`.padStart(7);
    return String(v).padStart(7);
}
function formatEntryLine(entry, pos, isHero = false) {
    const medal = pos === 1 ? em('top1') : pos === 2 ? em('top2') : pos === 3 ? em('top3') : `**#${pos}**`;
    const dur = LENGTH_ES[entry.length] || entry.length || '?';
    const mentions = entry.users.map((u) => `<@${u.user_id}>${u.gd_username ? ` \`${u.gd_username}\`` : ''}`).join(' | ');
    const links = entry.users.map((u) => formatProofLinks(u.progress_url, u.screenshot_url)).join(' | ');
    const aredl = entry.difficulty === 'Extreme Demon'
        ? `${em('extremedemon')} [${entry.aredl_rank != null ? `**#${entry.aredl_rank} AREDL**` : 'Ver en AREDL'}](<https://aredl.net/list/${entry.level_id}>)`
        : null;
    if (isHero) {
        const dl = Number(entry.downloads || 0).toLocaleString('en-US').padStart(11);
        const lk = Number(entry.likes || 0).toLocaleString('en-US').padStart(11);
        return [
            `### ${medal} __${entry.level_name}__ por ${entry.level_author}`,
            `${em('gdprofile')} ${mentions}`,
            `${em('download')} \`\`${dl}\`\`  ${em('like')} \`\`${lk}\`\``,
            `${em('clock')} \`\`${dur.padStart(11)}\`\`  ${em('info')} ID: \`${entry.level_id}\``,
            [aredl, `**Prueba:** ${links}`].filter(Boolean).join('  ·  '),
        ].join('\n');
    }
    return [
        `${medal} **__${entry.level_name}__** por ${entry.level_author}`,
        `${em('gdprofile')} ${mentions} · ${links}`,
        `${em('download')} \`${fmtCompact(entry.downloads)}\`  ${em('like')} \`${fmtCompact(entry.likes)}\`  ${em('clock')} ${dur}`,
        [aredl, `**ID:** \`${entry.level_id}\``].filter(Boolean).join(' · '),
    ].join('\n');
}
function buildDiffButtonsRow(entries) {
    const countOf = (diff) => groupAndSort(entries.filter((e) => e.difficulty === diff)).length;
    return {
        type: 1,
        components: [
            { type: 2, style: 2, emoji: gp.gdDiffEmojiObj('Extreme Demon'), label: String(countOf('Extreme Demon')), custom_id: 'hardest_diff:extreme:0' },
            { type: 2, style: 2, emoji: gp.gdDiffEmojiObj('Insane Demon'), label: String(countOf('Insane Demon')), custom_id: 'hardest_diff:insane:0' },
            { type: 2, style: 2, emoji: gp.gdDiffEmojiObj('Hard Demon'), label: String(countOf('Hard Demon')), custom_id: 'hardest_diff:hard:0' },
            { type: 2, style: 2, emoji: gp.gdDiffEmojiObj('Medium Demon'), label: String(countOf('Medium Demon')), custom_id: 'hardest_diff:medium:0' },
            { type: 2, style: 2, emoji: gp.gdDiffEmojiObj('Easy Demon'), label: String(countOf('Easy Demon')), custom_id: 'hardest_diff:easy:0' },
        ],
    };
}
function headerBlock(content, iconUrl) {
    if (iconUrl) {
        return {
            type: 9,
            accessory: { type: 11, media: { url: iconUrl }, description: null, spoiler: false },
            components: [{ type: 10, content }],
        };
    }
    return { type: 10, content };
}
async function buildTopPayload(entries, guildName, iconUrl) {
    const extremes = groupAndSort(entries.filter((e) => e.difficulty === 'Extreme Demon')).slice(0, 5);
    const allGrouped = groupAndSort(entries);
    const totalUnique = allGrouped.length;
    const totalPlayers = new Set(entries.map((e) => e.user_id)).size;
    const hero = extremes[0] ?? allGrouped[0] ?? null;
    const visuals = hero ? await fetchEntryVisuals(hero).catch(() => ({ bannerBuf: null, playerBuf: null })) : { bannerBuf: null, playerBuf: null };
    const files = [];
    const inner = [
        headerBlock(`### ${em('extremedemon')} ${guildName.toUpperCase()} - HARDEST LIST\n-# Ranking oficial de récords de Geometry Dash · **${totalUnique}** niveles · **${totalPlayers}** jugadores`, iconUrl),
        { type: 14, divider: true, spacing: 2 },
    ];
    if (!extremes.length) {
        if (visuals.bannerBuf && hero) {
            files.push(new discord_js_1.AttachmentBuilder(visuals.bannerBuf, { name: 'hardest_top1.png' }));
            inner.push({ type: 12, items: [{ media: { url: 'attachment://hardest_top1.png' }, description: null, spoiler: false }] });
            inner.push({ type: 14, divider: true, spacing: 1 });
        }
        inner.push({
            type: 10,
            content: totalUnique > 0
                ? `Todavía no hay **Extreme Demons** registrados, pero hay **${totalUnique}** récord(s) en otras dificultades.\nPulsa los botones de abajo para explorar cada categoría.`
                : 'Todavía no hay récords registrados en la Hardest List. ¡Sé el primero con `/hardest enviar`!',
        });
    }
    else {
        const top1 = extremes[0];
        if (visuals.bannerBuf) {
            files.push(new discord_js_1.AttachmentBuilder(visuals.bannerBuf, { name: 'hardest_top1.png' }));
            inner.push({ type: 12, items: [{ media: { url: 'attachment://hardest_top1.png' }, description: null, spoiler: false }] });
            inner.push({ type: 14, divider: true, spacing: 1 });
        }
        if (visuals.playerBuf) {
            files.push(new discord_js_1.AttachmentBuilder(visuals.playerBuf, { name: 'hardest_top1_player.png' }));
            inner.push({
                type: 9,
                accessory: { type: 11, media: { url: 'attachment://hardest_top1_player.png' }, description: null, spoiler: false },
                components: [{ type: 10, content: formatEntryLine(top1, 1, true) }],
            });
        }
        else {
            inner.push({
                type: 9,
                accessory: { type: 11, media: { url: gp.buildDiffIconUrl(top1) }, description: null, spoiler: false },
                components: [{ type: 10, content: formatEntryLine(top1, 1, true) }],
            });
        }
        if (extremes.length > 1) {
            inner.push({ type: 14, divider: true, spacing: 2 });
            extremes.slice(1).forEach((entry, idx) => {
                inner.push({
                    type: 9,
                    accessory: { type: 11, media: { url: gp.buildDiffIconUrl(entry) }, description: null, spoiler: false },
                    components: [{ type: 10, content: formatEntryLine(entry, idx + 2, false) }],
                });
                if (idx < extremes.length - 2)
                    inner.push({ type: 14, divider: true, spacing: 1 });
            });
        }
    }
    inner.push({ type: 14, divider: true, spacing: 2 });
    inner.push({ type: 10, content: '-# Usa `/hardest enviar` para registrar tu récord o `/hardest update` para actualizarlo · Explora por dificultad:' });
    inner.push(buildDiffButtonsRow(entries));
    return {
        components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
        files,
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
async function buildDiffPagePayload(entries, diffKey, page, iconUrl) {
    const diff = KEY_TO_DIFF[diffKey] || 'Extreme Demon';
    const sorted = groupAndSort(entries.filter((e) => e.difficulty === diff));
    const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
    const cur = Math.max(0, Math.min(page, totalPages - 1));
    const slice = sorted.slice(cur * PAGE_SIZE, (cur + 1) * PAGE_SIZE);
    const files = [];
    const inner = [
        headerBlock(`### ${DIFF_LABELS[diff] || diff}${totalPages > 1 ? ` - Página ${cur + 1}/${totalPages}` : ''}\n-# ${sorted.length} nivel(es) registrado(s) en esta categoría.`, iconUrl),
        { type: 14, divider: true, spacing: 2 },
    ];
    if (!slice.length) {
        inner.push({ type: 10, content: 'No hay entradas en esta categoría todavía.' });
    }
    else {
        if (cur === 0 && slice[0]) {
            const visuals = await fetchEntryVisuals(slice[0]).catch(() => ({ bannerBuf: null, playerBuf: null }));
            if (visuals.bannerBuf) {
                files.push(new discord_js_1.AttachmentBuilder(visuals.bannerBuf, { name: 'hardest_cat1.png' }));
                inner.push({ type: 12, items: [{ media: { url: 'attachment://hardest_cat1.png' }, description: null, spoiler: false }] });
                inner.push({ type: 14, divider: true, spacing: 1 });
            }
        }
        slice.forEach((entry, i) => {
            const pos = cur * PAGE_SIZE + i + 1;
            inner.push({
                type: 9,
                accessory: { type: 11, media: { url: gp.buildDiffIconUrl(entry) }, description: null, spoiler: false },
                components: [{ type: 10, content: formatEntryLine(entry, pos, pos === 1) }],
            });
            if (i < slice.length - 1)
                inner.push({ type: 14, divider: true, spacing: 1 });
        });
    }
    if (totalPages > 1) {
        const btns = [
            { type: 2, style: 2, label: '◀ Anterior', custom_id: `hardest_page:${diffKey}:${Math.max(0, cur - 1)}`, disabled: cur === 0 },
            { type: 2, style: 2, label: 'Siguiente ▶', custom_id: `hardest_page:${diffKey}:${Math.min(totalPages - 1, cur + 1)}`, disabled: cur >= totalPages - 1 },
        ];
        inner.push({ type: 14, divider: true, spacing: 1 });
        inner.push({ type: 1, components: btns });
    }
    return {
        components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
        files,
        flags: (discord_js_1.MessageFlags.IsComponentsV2 | discord_js_1.MessageFlags.Ephemeral),
        allowedMentions: { parse: [] },
    };
}
async function fetchEntryVisuals(entry) {
    const [bannerBuf, playerBuf] = await Promise.all([
        gp.fetchThumbUrl(entry.level_id)
            .then((u) => (u && !u.endsWith('noThumb.png') ? gp.renderLevelBannerBuffer(entry, u).catch(() => null) : null))
            .catch(() => null),
        entry.gd_username
            ? gp.fetchGDProfile(entry.gd_username).then((p) => (p ? gp.renderThumbIconBuffer(p).catch(() => null) : null)).catch(() => null)
            : Promise.resolve(null),
    ]);
    return { bannerBuf, playerBuf };
}
function proofLinkButtons(progressUrl, screenshotUrl) {
    const btns = [];
    if (progressUrl && /^https?:\/\//i.test(progressUrl)) {
        btns.push({ type: 2, style: 5, label: 'Ver video', url: progressUrl });
    }
    if (screenshotUrl && /^https?:\/\//i.test(screenshotUrl)) {
        btns.push({ type: 2, style: 5, label: 'Ver captura', url: screenshotUrl });
    }
    return btns;
}
async function buildReviewPayload(entry, statusLine) {
    const { bannerBuf, playerBuf } = statusLine
        ? { bannerBuf: null, playerBuf: null }
        : await fetchEntryVisuals(entry);
    const dur = LENGTH_ES[entry.length] || entry.length || '?';
    const aredl = entry.aredl_rank ? ` · **#${entry.aredl_rank} AREDL**` : '';
    const linkBtns = proofLinkButtons(entry.progress_url, entry.screenshot_url);
    const details = [
        `### __${entry.level_name}__ por ${entry.level_author}`,
        `${em('gdprofile')} **Jugador:** <@${entry.user_id}> (\`${entry.gd_username}\`)`,
        `${em('info')} **Nivel:** \`${entry.level_id}\` · **${entry.difficulty}**${aredl}`,
        `${em('clock')} ${dur}  ·  ${em('download')} ${Number(entry.downloads || 0).toLocaleString('en-US')}  ·  ${em('like')} ${Number(entry.likes || 0).toLocaleString('en-US')}`,
        !linkBtns.length ? `**Prueba:** Sin prueba` : null,
        `-# ID de solicitud: \`${entry.id}\``,
    ].filter(Boolean).join('\n');
    const files = [];
    const inner = [
        { type: 10, content: `### ${em('extremedemon')} Nueva solicitud de Hardest · ${entry.isUpdate ? 'Actualización' : 'Nuevo envío'}` },
        { type: 14, divider: true, spacing: 1 },
    ];
    if (bannerBuf) {
        files.push(new discord_js_1.AttachmentBuilder(bannerBuf, { name: 'hardest_banner.png' }));
        inner.push({ type: 12, items: [{ media: { url: 'attachment://hardest_banner.png' }, description: null, spoiler: false }] });
        inner.push({ type: 14, divider: true, spacing: 1 });
    }
    if (playerBuf) {
        files.push(new discord_js_1.AttachmentBuilder(playerBuf, { name: 'hardest_player.png' }));
        inner.push({
            type: 9,
            accessory: { type: 11, media: { url: 'attachment://hardest_player.png' }, description: null, spoiler: false },
            components: [{ type: 10, content: details }],
        });
    }
    else if (!bannerBuf) {
        inner.push({
            type: 9,
            accessory: { type: 11, media: { url: gp.buildDiffIconUrl(entry) }, description: null, spoiler: false },
            components: [{ type: 10, content: details }],
        });
    }
    else {
        inner.push({ type: 10, content: details });
    }
    inner.push({ type: 14, divider: true, spacing: 1 });
    if (statusLine) {
        inner.push({ type: 10, content: statusLine });
        if (linkBtns.length)
            inner.push({ type: 1, components: linkBtns });
    }
    else {
        inner.push({
            type: 1,
            components: [
                { type: 2, style: 3, custom_id: `hardest_approve:${entry.id}`, label: 'Aprobar' },
                { type: 2, style: 4, custom_id: `hardest_reject:${entry.id}`, label: 'Rechazar' },
                ...linkBtns,
            ],
        });
    }
    return {
        components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
        files,
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
async function buildApprovedAnnouncementPayload(entry) {
    const { bannerBuf, playerBuf } = await fetchEntryVisuals(entry);
    const aredl = entry.aredl_rank ? ` · **#${entry.aredl_rank} AREDL**` : '';
    const linkBtns = proofLinkButtons(entry.progress_url, entry.screenshot_url);
    const details = [
        `### __${entry.level_name}__ por ${entry.level_author}`,
        `${em('gdprofile')} <@${entry.user_id}> (\`${entry.gd_username}\`)`,
        `${em('info')} **Level ID:** \`${entry.level_id}\` · **${entry.difficulty}**${aredl}`,
    ].join('\n');
    const files = [];
    const inner = [
        { type: 10, content: `### ${em('top1')} ¡Nuevo récord aprobado en la Hardest List!` },
        { type: 14, divider: true, spacing: 1 },
    ];
    if (bannerBuf) {
        files.push(new discord_js_1.AttachmentBuilder(bannerBuf, { name: 'hardest_banner.png' }));
        inner.push({ type: 12, items: [{ media: { url: 'attachment://hardest_banner.png' }, description: null, spoiler: false }] });
        inner.push({ type: 14, divider: true, spacing: 1 });
    }
    if (playerBuf) {
        files.push(new discord_js_1.AttachmentBuilder(playerBuf, { name: 'hardest_player.png' }));
        inner.push({
            type: 9,
            accessory: { type: 11, media: { url: 'attachment://hardest_player.png' }, description: null, spoiler: false },
            components: [{ type: 10, content: details }],
        });
    }
    else {
        inner.push({
            type: 9,
            accessory: { type: 11, media: { url: gp.buildDiffIconUrl(entry) }, description: null, spoiler: false },
            components: [{ type: 10, content: details }],
        });
    }
    if (linkBtns.length) {
        inner.push({ type: 14, divider: true, spacing: 1 });
        inner.push({ type: 1, components: linkBtns });
    }
    return {
        components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
        files,
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { users: [entry.user_id] },
    };
}
async function refreshPinnedTop(guild, cfg) {
    if (!cfg.topChannelId || !cfg.topMessageId)
        return;
    const ch = await guild.channels.fetch(cfg.topChannelId).catch(() => null);
    if (!ch || !('messages' in ch))
        return;
    const msg = await ch.messages.fetch(cfg.topMessageId).catch(() => null);
    if (!msg)
        return;
    const payload = await buildTopPayload(cfg.entries, guild.name, guild.iconURL({ size: 128 }) || undefined);
    await msg.edit(payload).catch(() => { });
}
// ─── Slash Command ───────────────────────────────────────────────────────────
exports.registerSlash = true;
exports.guildScoped = true;
exports.data = new discord_js_1.SlashCommandBuilder()
    .setName('hardest')
    .setDescription('Sistema de Hardest List de Geometry Dash (Motor GP1)')
    .addSubcommand((s) => s.setName('enviar').setDescription('Envía tu nivel más difícil a la Hardest List'))
    .addSubcommand((s) => s.setName('update').setDescription('Actualiza tu nivel en la Hardest List'))
    .addSubcommand((s) => s.setName('list').setDescription('[Admin] Muestra todas las entradas con sus IDs'))
    .addSubcommand((s) => s.setName('delete')
    .setDescription('[Admin] Elimina una entrada por ID')
    .addStringOption((o) => o.setName('id').setDescription('ID de la entrada').setRequired(true)))
    .addSubcommand((s) => s.setName('canal')
    .setDescription('[Admin] Canal de anuncios de nuevos envíos aprobados')
    .addChannelOption((o) => o.setName('canal').setDescription('Canal').setRequired(true)))
    .addSubcommand((s) => s.setName('log')
    .setDescription('[Admin] Canal donde el staff aprueba/rechaza solicitudes')
    .addChannelOption((o) => o.setName('canal').setDescription('Canal de revisiones').setRequired(true)))
    .addSubcommand((s) => s.setName('topmsg').setDescription('[Admin] Fija el mensaje principal del Top Hardest List aquí'))
    .addSubcommand((s) => s.setName('rankset')
    .setDescription('[Admin] Asigna manualmente el rank AREDL a una entrada')
    .addStringOption((o) => o.setName('id').setDescription('ID de la entrada').setRequired(true))
    .addIntegerOption((o) => o.setName('rank').setDescription('Posición AREDL').setRequired(true).setMinValue(1)))
    .addSubcommand((s) => s.setName('reset').setDescription('[Admin] Reinicia todas las entradas de la Hardest List'));
async function execute(interaction) {
    if (!interaction.guild)
        return;
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guild.id;
    if (sub === 'enviar' || sub === 'update') {
        if (typeof interaction.showModal !== 'function') {
            await interaction.reply({ content: `${EMOJI.INFO} Usa \`/hardest ${sub}\` como comando slash para abrir el formulario.`, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const linked = await gdLinks.getLinkByDiscord(interaction.user.id).catch(() => null);
        const gdInput = new discord_js_1.TextInputBuilder()
            .setCustomId('gd_username')
            .setLabel('Tu usuario en Geometry Dash')
            .setStyle(discord_js_1.TextInputStyle.Short)
            .setPlaceholder('Ej: Riot')
            .setRequired(true)
            .setMaxLength(50);
        if (linked?.gdUsername)
            gdInput.setValue(linked.gdUsername);
        const modal = new discord_js_1.ModalBuilder()
            .setCustomId(sub === 'enviar' ? 'hardest_submit_new' : 'hardest_submit_update')
            .setTitle(sub === 'enviar' ? 'Enviar a la Hardest List' : 'Actualizar tu Hardest');
        modal.addComponents(new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.TextInputBuilder().setCustomId('level_id').setLabel('ID del nivel en Geometry Dash').setStyle(discord_js_1.TextInputStyle.Short).setPlaceholder('Ej: 105219046').setRequired(true).setMaxLength(12)), new discord_js_1.ActionRowBuilder().addComponents(gdInput), new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.TextInputBuilder().setCustomId('progress_url').setLabel('Enlace del video / prueba (opcional)').setStyle(discord_js_1.TextInputStyle.Short).setPlaceholder('https://youtu.be/...').setRequired(false).setMaxLength(200)), new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.TextInputBuilder().setCustomId('screenshot_url').setLabel('Enlace de captura (opcional)').setStyle(discord_js_1.TextInputStyle.Short).setPlaceholder('https://...').setRequired(false).setMaxLength(200)));
        await interaction.showModal(modal);
        return;
    }
    const canManage = Boolean(interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.Administrator)
        || interaction.member?.permissions?.has?.(discord_js_1.PermissionFlagsBits.Administrator));
    if (!canManage) {
        await interaction.reply({ content: `${EMOJI.DENY} Solo administradores pueden usar este subcomando.`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    const cfg = await hardestDb.getHardestConfig(guildId);
    if (sub === 'canal') {
        const ch = interaction.options.getChannel('canal', true);
        cfg.channelId = ch.id;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await interaction.reply({ content: `${EMOJI.APPROVE} Canal de anuncios configurado en <#${ch.id}>.`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    if (sub === 'log') {
        const ch = interaction.options.getChannel('canal', true);
        cfg.logChannelId = ch.id;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await interaction.reply({ content: `${EMOJI.APPROVE} Canal de revisión del staff configurado en <#${ch.id}>.`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    if (sub === 'topmsg') {
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const payload = await buildTopPayload(cfg.entries, interaction.guild.name, interaction.guild.iconURL({ size: 128 }) || undefined);
        const posted = await interaction.channel?.send(payload).catch(() => null);
        if (!posted) {
            await interaction.editReply({ content: `${EMOJI.DENY} No pude enviar el mensaje en este canal.` });
            return;
        }
        cfg.topChannelId = interaction.channelId;
        cfg.topMessageId = posted.id;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await interaction.editReply({ content: `${EMOJI.APPROVE} Top Hardest List fijado y ordenado con **Motor GP1**.` });
        return;
    }
    if (sub === 'list') {
        if (!cfg.entries.length) {
            await interaction.reply({ content: 'La Hardest List está vacía.', flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const sorted = groupAndSort(cfg.entries);
        const lines = sorted.slice(0, 30).map((e, i) => `**#${i + 1}** \`${e.id}\` - **${e.level_name}** (${e.difficulty}) - ${e.users.map((u) => `<@${u.user_id}>`).join(', ')}`);
        await interaction.reply({ content: `### Hardest List\n${lines.join('\n')}`, flags: discord_js_1.MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        return;
    }
    if (sub === 'delete') {
        const id = interaction.options.getString('id', true);
        const idx = cfg.entries.findIndex((e) => e.id === id);
        if (idx === -1) {
            await interaction.reply({ content: `${EMOJI.DENY} No se encontró una entrada con ID \`${id}\`.`, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const [removed] = cfg.entries.splice(idx, 1);
        await hardestDb.saveHardestConfig(guildId, cfg);
        await refreshPinnedTop(interaction.guild, cfg);
        await interaction.reply({ content: `${EMOJI.APPROVE} Entrada \`${id}\` (**${removed.level_name}**) eliminada.`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    if (sub === 'rankset') {
        const id = interaction.options.getString('id', true);
        const rank = interaction.options.getInteger('rank', true);
        const entry = cfg.entries.find((e) => e.id === id);
        if (!entry) {
            await interaction.reply({ content: `${EMOJI.DENY} No se encontró una entrada con ID \`${id}\`.`, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        entry.aredl_rank = rank;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await refreshPinnedTop(interaction.guild, cfg);
        await interaction.reply({ content: `${EMOJI.APPROVE} **${entry.level_name}** actualizado a **#${rank} AREDL**.`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    if (sub === 'reset') {
        cfg.entries = [];
        cfg.pending = {};
        await hardestDb.saveHardestConfig(guildId, cfg);
        await refreshPinnedTop(interaction.guild, cfg);
        await interaction.reply({ content: `${EMOJI.APPROVE} Hardest List reiniciada.`, flags: discord_js_1.MessageFlags.Ephemeral });
    }
}
// ─── Interactive Modal & Button Handlers ─────────────────────────────────────
async function handleHardestModal(interaction) {
    if (!interaction.inGuild() || !interaction.guild)
        return;
    await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
    const isUpdate = interaction.customId === 'hardest_submit_update';
    const levelIdRaw = interaction.fields.getTextInputValue('level_id').trim();
    const gdUsername = interaction.fields.getTextInputValue('gd_username').trim();
    const progressUrl = interaction.fields.getTextInputValue('progress_url').trim() || null;
    const screenshotUrl = interaction.fields.getTextInputValue('screenshot_url').trim() || null;
    if (!/^\d{1,12}$/.test(levelIdRaw)) {
        await interaction.editReply({ content: `${EMOJI.DENY} El ID del nivel debe ser solo números.` });
        return;
    }
    const levels = await gp.searchGDLevels(levelIdRaw, { count: 1 });
    const level = levels[0];
    if (!level) {
        await interaction.editReply({ content: `${EMOJI.DENY} No encontré el nivel \`${levelIdRaw}\` en Geometry Dash.` });
        return;
    }
    const aredlRank = level.difficulty === 'Extreme Demon' ? await gp.fetchAREDLRank(level.id) : null;
    const entryId = crypto.randomBytes(4).toString('hex');
    const entry = {
        id: entryId,
        level_id: Number(level.id),
        user_id: interaction.user.id,
        gd_username: gdUsername,
        progress_url: progressUrl,
        screenshot_url: screenshotUrl,
        level_name: String(level.name),
        level_author: String(level.author || 'Desconocido'),
        difficulty: String(level.difficulty || 'NA'),
        stars: Number(level.stars || 0),
        coins: Number(level.coins || 0),
        verifiedCoins: Boolean(level.verifiedCoins),
        epic: Boolean(level.epic),
        legendary: Boolean(level.legendary),
        mythic: Boolean(level.mythic),
        featured: Boolean(level.featured),
        downloads: Number(level.downloads || 0),
        likes: Number(level.likes || 0),
        length: String(level.length || '?'),
        aredl_rank: aredlRank,
        submitted_at: Date.now(),
        isUpdate,
    };
    const cfg = await hardestDb.getHardestConfig(interaction.guild.id);
    if (!cfg.logChannelId) {
        if (isUpdate)
            cfg.entries = cfg.entries.filter((e) => e.user_id !== interaction.user.id);
        cfg.entries.push(entry);
        await hardestDb.saveHardestConfig(interaction.guild.id, cfg);
        await refreshPinnedTop(interaction.guild, cfg);
        await interaction.editReply({ content: `${EMOJI.APPROVE} **${entry.level_name}** (${entry.difficulty}) añadido a la Hardest List.` });
        return;
    }
    cfg.pending[entryId] = entry;
    await hardestDb.saveHardestConfig(interaction.guild.id, cfg);
    const logCh = await interaction.guild.channels.fetch(cfg.logChannelId).catch(() => null);
    if (logCh && 'send' in logCh) {
        const reviewPayload = await buildReviewPayload(entry);
        await logCh.send(reviewPayload).catch(() => { });
    }
    await interaction.editReply({ content: `${EMOJI.APPROVE} Tu solicitud para **${entry.level_name}** (\`${entryId}\`) fue enviada al staff para revisión.` });
}
async function handleHardestButton(interaction) {
    if (!interaction.inGuild() || !interaction.guild)
        return;
    const id = interaction.customId;
    const cfg = await hardestDb.getHardestConfig(interaction.guild.id);
    if (id.startsWith('hardest_diff:')) {
        const [, diffKey, pageRaw] = id.split(':');
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const payload = await buildDiffPagePayload(cfg.entries, diffKey, Number(pageRaw) || 0, interaction.guild.iconURL({ size: 128 }) || undefined);
        await interaction.editReply({ components: payload.components, files: payload.files, flags: discord_js_1.MessageFlags.IsComponentsV2 });
        return;
    }
    if (id.startsWith('hardest_page:')) {
        const [, diffKey, pageRaw] = id.split(':');
        await interaction.deferUpdate();
        const payload = await buildDiffPagePayload(cfg.entries, diffKey, Number(pageRaw) || 0, interaction.guild.iconURL({ size: 128 }) || undefined);
        await interaction.editReply({ components: payload.components, files: payload.files });
        return;
    }
    if (id.startsWith('hardest_approve:') || id.startsWith('hardest_reject:')) {
        if (!interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: `${EMOJI.DENY} Solo administradores pueden revisar solicitudes.`, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const approved = id.startsWith('hardest_approve:');
        const entryId = id.split(':')[1];
        const pending = cfg.pending[entryId];
        if (!pending) {
            await interaction.reply({ content: `${EMOJI.DENY} Esa solicitud ya fue procesada.`, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        await interaction.deferUpdate();
        delete cfg.pending[entryId];
        if (approved) {
            if (pending.isUpdate)
                cfg.entries = cfg.entries.filter((e) => e.user_id !== pending.user_id);
            const { isUpdate: _u, ...clean } = pending;
            cfg.entries.push(clean);
        }
        await hardestDb.saveHardestConfig(interaction.guild.id, cfg);
        if (approved) {
            await refreshPinnedTop(interaction.guild, cfg);
            if (cfg.channelId) {
                const ch = await interaction.guild.channels.fetch(cfg.channelId).catch(() => null);
                if (ch && 'send' in ch) {
                    const announcePayload = await buildApprovedAnnouncementPayload(pending);
                    await ch.send(announcePayload).catch(() => { });
                }
            }
        }
        const statusLine = `${approved ? `${EMOJI.APPROVE} **Aprobada**` : `${EMOJI.DENY} **Rechazada**`} por <@${interaction.user.id}>.`;
        const donePayload = await buildReviewPayload(pending, statusLine);
        await interaction.editReply({ components: donePayload.components, files: [] });
    }
}
