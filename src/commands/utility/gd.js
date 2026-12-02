"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.data = exports.guildScoped = exports.registerSlash = void 0;
exports.execute = execute;
// i18n-ignore-file: Geometry Dash full command suite powered by Motor GP1 (Geometry Petto — Rust WASM).
// Written in TypeScript: `npm run build:ts` compiles it over src/commands/utility/gd.js.
const discord_js_1 = require("discord.js");
const gp = require('../../engines/gp');
const { formatNumber, languageOf } = require('../../i18n');
const em = gp.gdEmoji;
function matchesRating(level, rating) {
    if (!rating)
        return true;
    if (rating === 'featured')
        return Boolean(level.featured);
    if (rating === 'epic')
        return Boolean(level.epic);
    if (rating === 'legendary')
        return Boolean(level.legendary);
    if (rating === 'mythic')
        return Boolean(level.mythic);
    if (rating === 'demon')
        return Boolean(level.demon);
    return true;
}
function buildLevelCard(level, lang, extra = {}) {
    const diffUrl = gp.buildDiffIconUrl(level);
    const tier = level.mythic ? '🔮 **Mythic** · ' : level.legendary ? '💫 **Legendary** · ' : level.epic ? '✨ **Epic** · ' : level.featured ? `${em('star')} **Featured** · ` : '';
    const stars = Number(level.stars ?? 0) > 0 ? `${em('star')} **${level.stars}**  ` : '';
    const dl = formatNumber(lang, Number(level.downloads ?? 0));
    const rawLikes = Number(level.likes ?? 0);
    const likeEmoji = rawLikes < 0 ? em('dislike') : em('like');
    const likes = formatNumber(lang, rawLikes);
    const song = level.songName ? `\n${em('music')} **${level.songName}** — ${level.songAuthor || 'Unknown'}${extra.detailed && level.songID ? ` (\`${level.songID}\`)` : ''}` : '';
    const aredl = extra.aredlRank != null ? `\n${em('demon')} **#${extra.aredlRank} AREDL** ([aredl.net](https://aredl.net/list/${level.id}))` : '';
    const desc = level.description && level.description !== '(No description provided)' ? `\n> ${String(level.description).slice(0, 240)}` : '';
    const detailLine = extra.detailed
        ? `\n${em('info')} Objetos: **${formatNumber(lang, Number(level.objects ?? 0))}** · Versión: **${level.gameVersion || '?'}** · Orbs: **${formatNumber(lang, Number(level.orbs ?? 0))}**`
        : '';
    const header = extra.badgeTitle ? `${extra.badgeTitle}\n` : '';
    const text = `${header}### ${level.name}\n${em('player')} **${level.author || 'Unknown'}** · ID: \`${level.id}\`\n${tier}${stars}${em('download')} ${dl}  ${likeEmoji} ${likes}  ${em('clock')} ${level.length || '?'}${song}${detailLine}${aredl}${desc}`;
    const inner = [
        {
            type: 9,
            accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false },
            components: [{ type: 10, content: text }],
        },
    ];
    if (extra.thumbUrl && !extra.thumbUrl.endsWith('noThumb.png')) {
        inner.push({ type: 12, items: [{ media: { url: extra.thumbUrl } }] });
    }
    inner.push({ type: 14, divider: true, spacing: 1 });
    inner.push({ type: 10, content: `-# Geometry Petto · Motor GP1 (${gp.engineInfo().runtime})` });
    return {
        components: [{ type: 17, accent_color: 0x5865f2, spoiler: false, components: inner }],
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
exports.registerSlash = true;
exports.guildScoped = true;
exports.data = new discord_js_1.SlashCommandBuilder()
    .setName('gd')
    .setDescription('Geometry Dash profiles, levels, global rank & daily/weekly/event — Motor GP1')
    .addSubcommand((sub) => sub.setName('profile')
    .setDescription('Show a Geometry Dash player profile and UHD icon kit')
    .addStringOption((opt) => opt.setName('username').setDescription('Geometry Dash username').setRequired(true).setMaxLength(50))
    .addBooleanOption((opt) => opt.setName('detailed').setDescription('Show extra profile details & privacy settings').setRequired(false)))
    .addSubcommand((sub) => sub.setName('global')
    .setDescription('Show a player’s relative global leaderboard position')
    .addStringOption((opt) => opt.setName('username').setDescription('Geometry Dash username').setRequired(true).setMaxLength(50))
    .addStringOption((opt) => opt.setName('stat')
    .setDescription('Leaderboard stat')
    .setRequired(false)
    .addChoices({ name: 'Stars', value: 'stars' }, { name: 'Moons', value: 'moons' }, { name: 'Creator Points', value: 'cp' })))
    .addSubcommand((sub) => sub.setName('search')
    .setDescription('Search a Geometry Dash level by name or ID')
    .addStringOption((opt) => opt.setName('query').setDescription('Level name or ID').setRequired(true).setMaxLength(80))
    .addBooleanOption((opt) => opt.setName('detailed').setDescription('Show extra level info (objects, orbs, version)').setRequired(false))
    .addStringOption((opt) => opt.setName('rating')
    .setDescription('Filter by rating')
    .setRequired(false)
    .addChoices({ name: 'Featured', value: 'featured' }, { name: 'Epic', value: 'epic' }, { name: 'Legendary', value: 'legendary' }, { name: 'Mythic', value: 'mythic' }, { name: 'Demon', value: 'demon' })))
    .addSubcommand((sub) => sub.setName('level-by')
    .setDescription('Show levels created by a Geometry Dash player')
    .addStringOption((opt) => opt.setName('username').setDescription('Geometry Dash creator username').setRequired(true).setMaxLength(50))
    .addStringOption((opt) => opt.setName('rating')
    .setDescription('Filter by rating')
    .setRequired(false)
    .addChoices({ name: 'Featured', value: 'featured' }, { name: 'Epic', value: 'epic' }, { name: 'Legendary', value: 'legendary' }, { name: 'Mythic', value: 'mythic' }, { name: 'Demon', value: 'demon' })))
    .addSubcommand((sub) => sub.setName('dwe')
    .setDescription('Show the current Daily, Weekly Demon, or Event level')
    .addStringOption((opt) => opt.setName('type')
    .setDescription('Daily, Weekly or Event')
    .setRequired(true)
    .addChoices({ name: 'Daily', value: 'daily' }, { name: 'Weekly Demon', value: 'weekly' }, { name: 'Event', value: 'event' }))
    .addBooleanOption((opt) => opt.setName('detailed').setDescription('Show extra level info').setRequired(false)));
async function execute(interaction) {
    await interaction.deferReply();
    const lang = await languageOf(interaction);
    const sub = interaction.options.getSubcommand();
    if (sub === 'profile') {
        const username = interaction.options.getString('username', true);
        const detailed = interaction.options.getBoolean('detailed') ?? false;
        const profile = await gp.fetchGDProfile(username);
        if (!profile) {
            await interaction.editReply({ content: `No se encontró el perfil de Geometry Dash \`${username}\`.` });
            return;
        }
        const [iconBuf, statsBuf] = await Promise.all([
            gp.renderIconKitBuffer(profile).catch(() => null),
            detailed ? gp.renderDetailedStatsBuffer(profile).catch(() => null) : Promise.resolve(null),
        ]);
        const files = [];
        if (iconBuf)
            files.push(new discord_js_1.AttachmentBuilder(iconBuf, { name: 'iconkit.png' }));
        if (statsBuf)
            files.push(new discord_js_1.AttachmentBuilder(statsBuf, { name: 'stats.png' }));
        const rank = Number(profile.rank ?? 0);
        const rankStr = rank > 0 ? `${gp.rankEmoji(rank)} **#${formatNumber(lang, rank)}**` : `${gp.rankEmoji(0)} Sin rango`;
        const statsLines = [
            `${em('star')} **${formatNumber(lang, Number(profile.stars ?? 0))}**  ·  ${em('moon')} **${formatNumber(lang, Number(profile.moons ?? 0))}**  ·  ${em('diamond')} **${formatNumber(lang, Number(profile.diamonds ?? 0))}**`,
            `${em('coin')} **${formatNumber(lang, Number(profile.coins ?? 0))}**  ·  ${em('usercoin')} **${formatNumber(lang, Number(profile.userCoins ?? 0))}**  ·  ${em('demon')} **${formatNumber(lang, Number(profile.demons ?? 0))}**  ·  ${em('cp')} **${formatNumber(lang, Number(profile.cp ?? 0))}**`,
        ];
        if (detailed) {
            const priv = `${em('friends')} Solicitudes: **${profile.friendRequests ? 'Abiertas' : 'Cerradas'}** · ${em('message')} Mensajes: **${profile.messages || 'all'}** · ${em('comments')} Comentarios: **${profile.commentHistory || 'all'}**`;
            statsLines.push(priv);
        }
        const socials = [];
        if (profile.youtube)
            socials.push(`${em('youtube')} [YouTube](<https://youtube.com/channel/${profile.youtube}>)`);
        if (profile.twitter)
            socials.push(`${em('twitter')} [Twitter](<https://twitter.com/${profile.twitter}>)`);
        if (profile.twitch)
            socials.push(`${em('twitch')} [Twitch](<https://twitch.tv/${profile.twitch}>)`);
        const inner = [
            {
                type: 10,
                content: `### ${em('gdprofile')} ${profile.username}\n${rankStr}\n${statsLines.join('\n')}${socials.length ? `\n${socials.join(' · ')}` : ''}`,
            },
        ];
        if (iconBuf)
            inner.push({ type: 12, items: [{ media: { url: 'attachment://iconkit.png' } }] });
        if (statsBuf)
            inner.push({ type: 12, items: [{ media: { url: 'attachment://stats.png' } }] });
        inner.push({ type: 14, divider: true, spacing: 1 });
        inner.push({ type: 10, content: `-# Account ID: ${profile.accountID ?? '?'} · Player ID: ${profile.playerID ?? '?'} · Geometry Petto (GP1 · ${gp.engineInfo().runtime})` });
        await interaction.editReply({
            components: [{ type: 17, accent_color: 0x5865f2, spoiler: false, components: inner }],
            files,
            flags: discord_js_1.MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
        });
        return;
    }
    if (sub === 'global') {
        const username = interaction.options.getString('username', true);
        const stat = (interaction.options.getString('stat') ?? 'stars');
        const profile = await gp.fetchGDProfile(username);
        if (!profile?.accountID) {
            await interaction.editReply({ content: `No se encontró el perfil de Geometry Dash \`${username}\`.` });
            return;
        }
        const board = await gp.fetchGDLeaderboard(profile.accountID, stat);
        if (!board.length) {
            await interaction.editReply({ content: `No se pudo obtener el leaderboard global para **${profile.username}**.` });
            return;
        }
        const statIcon = stat === 'cp' ? em('cp') : stat === 'moons' ? em('moon') : em('star');
        const lines = board.slice(0, 10).map((row) => {
            const r = Number(row.rank ?? 0);
            const val = stat === 'cp' ? Number(row.cp ?? 0) : stat === 'moons' ? Number(row.moons ?? 0) : Number(row.stars ?? 0);
            const isTarget = String(row.accountID) === String(profile.accountID);
            const nameStr = isTarget ? `**${row.username}** ◀` : String(row.username);
            return `${gp.rankEmoji(r)} **#${formatNumber(lang, r)}** — ${nameStr} · ${statIcon} ${formatNumber(lang, val)}`;
        });
        await interaction.editReply({
            components: [{
                    type: 17,
                    accent_color: 0x5865f2,
                    spoiler: false,
                    components: [
                        { type: 10, content: `### ${em('gdprofile')} Leaderboard Global · ${profile.username}\n${lines.join('\n')}` },
                        { type: 14, divider: true, spacing: 1 },
                        { type: 10, content: `-# Geometry Petto · Motor GP1 (${gp.engineInfo().runtime})` },
                    ],
                }],
            flags: discord_js_1.MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
        });
        return;
    }
    if (sub === 'search') {
        const query = interaction.options.getString('query', true);
        const detailed = interaction.options.getBoolean('detailed') ?? false;
        const rating = interaction.options.getString('rating');
        const levels = await gp.searchGDLevels(query, { count: 10 });
        const level = levels.find((lv) => matchesRating(lv, rating));
        if (!level) {
            await interaction.editReply({ content: `No se encontró ningún nivel para \`${query}\`.` });
            return;
        }
        const [thumbUrl, aredlRank] = await Promise.all([
            gp.fetchThumbUrl(level.id),
            level.difficulty === 'Extreme Demon' ? gp.fetchAREDLRank(level.id) : Promise.resolve(null),
        ]);
        await interaction.editReply(buildLevelCard(level, lang, { thumbUrl, aredlRank, detailed }));
        return;
    }
    if (sub === 'level-by') {
        const username = interaction.options.getString('username', true);
        const rating = interaction.options.getString('rating');
        const profile = await gp.fetchGDProfile(username);
        const raw = profile?.playerID
            ? await gp.searchGDLevels(username, { playerId: String(profile.playerID), count: 10 })
            : await gp.searchGDLevels(username, { creator: true, count: 10 });
        const levels = raw.filter((lv) => matchesRating(lv, rating)).slice(0, 5);
        if (!levels.length) {
            await interaction.editReply({ content: `No se encontraron niveles creados por \`${username}\`.` });
            return;
        }
        const rows = levels.map((lv, i) => `**${i + 1}. ${lv.name}** (\`${lv.id}\`) — ${lv.difficulty || 'NA'} · ${em('star')} ${lv.stars ?? 0} · ${em('download')} ${formatNumber(lang, Number(lv.downloads ?? 0))}`);
        await interaction.editReply({
            components: [{
                    type: 17,
                    accent_color: 0x5865f2,
                    spoiler: false,
                    components: [
                        { type: 10, content: `### ${em('player')} Niveles de ${profile?.username ?? username}\n${rows.join('\n')}` },
                        { type: 14, divider: true, spacing: 1 },
                        { type: 10, content: `-# Geometry Petto · Motor GP1 (${gp.engineInfo().runtime})` },
                    ],
                }],
            flags: discord_js_1.MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
        });
        return;
    }
    if (sub === 'dwe') {
        const kind = interaction.options.getString('type', true);
        const detailed = interaction.options.getBoolean('detailed') ?? false;
        const level = await gp.fetchDWE(kind);
        if (!level) {
            await interaction.editReply({ content: 'No se pudo obtener el nivel actual desde los servidores de Geometry Dash.' });
            return;
        }
        const badgeTitle = kind === 'daily' ? `${em('daily')} **Daily Level**` : kind === 'weekly' ? `${em('weekly')} **Weekly Demon**` : `${em('event')} **Event Level**`;
        const thumbUrl = await gp.fetchThumbUrl(level.id);
        await interaction.editReply(buildLevelCard(level, lang, { thumbUrl, badgeTitle, detailed }));
    }
}
