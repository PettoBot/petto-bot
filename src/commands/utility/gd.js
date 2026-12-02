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
    const headerParts = [
        `### __${level.name}__ by ${level.author || 'Unknown'}`,
    ];
    if (level.description && level.description !== '(Sin descripción)' && level.description !== '(No description provided)') {
        headerParts.push(`**Description:** ${String(level.description).slice(0, 240)}`, '');
    }
    headerParts.push(`${em('download')} ${dl}`, `${likeEmoji} ${likes}`, `${em('clock')} ${level.length || '?'}`);
    if (extra.badgeTitle) {
        headerParts.push(extra.badgeTitle);
    }
    else {
        headerParts.push(`${tier}${stars}${level.difficulty || 'NA'}${Number(level.coins ?? 0) > 0 ? ` · ${em('usercoin')} ${level.coins}` : ''}`);
    }
    if (aredl)
        headerParts.push(aredl.trim());
    const detailLines = [
        `**Level ID:** ${level.id}`,
        Number(level.objects ?? 0) > 0 ? `**Objects:** ${formatNumber(lang, Number(level.objects))}` : null,
        `**Version:** ${level.version || 1}`,
        level.gameVersion ? `**Game Version:** ${level.gameVersion}` : null,
        Number(level.copiedID ?? 0) > 0 ? `**Original Copy:** ${level.copiedID}` : null,
        level.twoPlayer ? '**2-Player:** Yes' : null,
        extra.detailed && Number(level.orbs ?? 0) > 0 ? `**Orbs:** ${formatNumber(lang, Number(level.orbs))}` : null,
    ].filter(Boolean);
    const songIdNum = Number(level.songID ?? 0);
    const isMusicLib = songIdNum >= 10_000_000;
    const isNewgrounds = songIdNum > 100 && !isMusicLib;
    const songMetaLines = [
        `${em('music')} __${level.songName || 'Official Song'}__ by ${level.songAuthor || 'RobTop'}`,
        isMusicLib ? `Music Library ID: ${songIdNum}` : isNewgrounds ? `Newgrounds ID: ${songIdNum}` : null,
        `${Number(level.songCount ?? 1)} Song · ${Number(level.sfxCount ?? 0)} SFX`,
    ].filter(Boolean);
    const songSection = {
        type: 9,
        components: [{ type: 10, content: songMetaLines.join('\n') }],
        ...(isNewgrounds ? {
            accessory: { type: 2, style: 5, url: `https://www.newgrounds.com/audio/listen/${songIdNum}`, label: 'Download' },
        } : {}),
    };
    const inner = [
        {
            type: 9,
            accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false },
            components: [{ type: 10, content: headerParts.join('\n') }],
        },
        { type: 14, divider: true, spacing: 2 },
        { type: 10, content: detailLines.join('\n') },
        { type: 14, divider: true, spacing: 2 },
        isNewgrounds ? songSection : songSection.components[0],
    ];
    if (extra.thumbUrl && !extra.thumbUrl.endsWith('noThumb.png')) {
        inner.push({ type: 14, divider: true, spacing: 2 });
        inner.push({ type: 12, items: [{ media: { url: extra.thumbUrl }, description: null, spoiler: false }] });
    }
    return {
        components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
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
function padStat(n) {
    return String(Number(n || 0).toLocaleString('en-US')).padStart(7);
}
function statPair(e1Key, val1, e2Key, val2) {
    return `${em(e1Key)} \`${padStat(val1)}\`  ${em(e2Key)} \`${padStat(val2)}\``;
}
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
        const [thumbBuf, iconBuf, statsBuf] = await Promise.all([
            gp.renderThumbIconBuffer(profile).catch(() => null),
            gp.renderIconKitBuffer(profile).catch(() => null),
            detailed ? gp.renderDetailedStatsBuffer(profile).catch(() => null) : Promise.resolve(null),
        ]);
        const files = [];
        if (thumbBuf)
            files.push(new discord_js_1.AttachmentBuilder(thumbBuf, { name: 'thumb.png' }));
        if (iconBuf)
            files.push(new discord_js_1.AttachmentBuilder(iconBuf, { name: 'icons.png' }));
        if (statsBuf)
            files.push(new discord_js_1.AttachmentBuilder(statsBuf, { name: 'detailed.png' }));
        const modBadge = profile.moderator === 2 ? '👑 ' : profile.moderator === 1 ? '🛡️ ' : '';
        const rank = Number(profile.rank ?? 0);
        const rankE = gp.rankEmoji(rank);
        const rankVal = rank > 0 ? rank.toLocaleString('en-US') : '—';
        const statsLines = [
            statPair('star', profile.stars, 'moon', profile.moons),
            statPair('coin', profile.coins, 'usercoin', profile.userCoins),
            statPair('diamond', profile.diamonds, 'demon', profile.demons),
            `${em('cp')} \`${padStat(profile.cp)}\`  ${rankE} \`${rankVal.padStart(7)}\``,
        ];
        if (statsBuf) {
            const dailyCount = profile.classicLevelsCompleted?.daily || 0;
            const weeklyCount = profile.classicDemonsCompleted?.weekly || 0;
            statsLines.push(statPair('daily', dailyCount, 'weekly', weeklyCount));
        }
        const header = `### ${modBadge}${profile.username}'s Profile\n\n${statsLines.join('\n')}`;
        const socials = [];
        if (profile.youtube)
            socials.push(`${em('youtube')} [**YouTube**](<https://youtube.com/channel/${profile.youtube}>)`);
        if (profile.twitter)
            socials.push(`${em('twitter')} [**Twitter**](<https://twitter.com/${profile.twitter}>)`);
        if (profile.twitch)
            socials.push(`${em('twitch')} [**Twitch**](<https://twitch.tv/${profile.twitch}>)`);
        const historyLabel = { all: 'Public', friends: 'Friends Only', off: 'Private' };
        const msgLabel = { all: 'Enabled', friends: 'Friends Only', off: 'Disabled' };
        const infoLines = [
            `${em('info')} **Account ID:** ${profile.accountID ?? '?'}`,
            `${em('player')} **Player ID:** ${profile.playerID ?? '?'}`,
            `${em('comments')} **Comment History:** ${historyLabel[profile.commentHistory] ?? profile.commentHistory ?? 'Public'}`,
            `${em('friends')} **Friend Requests:** ${profile.friendRequests ? 'Enabled' : 'Disabled'}`,
            `${em('message')} **Private Messages:** ${msgLabel[profile.messages] ?? profile.messages ?? 'Enabled'}`,
        ];
        const infoBlock = [socials.length ? socials.join('　 ') : null, infoLines.join('\n')].filter(Boolean).join('\n\n');
        const inner = [
            thumbBuf
                ? {
                    type: 9,
                    accessory: { type: 11, media: { url: 'attachment://thumb.png' }, description: null, spoiler: false },
                    components: [{ type: 10, content: header }],
                }
                : { type: 10, content: header },
            { type: 14, divider: true, spacing: 2 },
        ];
        if (statsBuf) {
            inner.push({ type: 12, items: [{ media: { url: 'attachment://detailed.png' }, description: null, spoiler: false }] });
            inner.push({ type: 14, divider: true, spacing: 2 });
        }
        inner.push({ type: 10, content: infoBlock });
        if (iconBuf) {
            inner.push({ type: 14, divider: true, spacing: 2 });
            inner.push({ type: 12, items: [{ media: { url: 'attachment://icons.png' }, description: null, spoiler: false }] });
        }
        await interaction.editReply({
            components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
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
        const [board, thumbBuf] = await Promise.all([
            gp.fetchGDLeaderboard(profile.accountID, stat),
            gp.renderThumbIconBuffer(profile).catch(() => null),
        ]);
        if (!board.length) {
            await interaction.editReply({ content: `No se pudo obtener el leaderboard global para **${profile.username}**.` });
            return;
        }
        const statMeta = stat === 'cp'
            ? { icon: em('cp'), name: 'Creator Points', val: (p) => Number(p.cp ?? 0) }
            : stat === 'moons'
                ? { icon: em('moon'), name: 'Moons', val: (p) => Number(p.moons ?? 0) }
                : { icon: em('star'), name: 'Stars', val: (p) => Number(p.stars ?? 0) };
        const fmt = (n) => Number(n || 0).toLocaleString('en-US');
        const idx = board.findIndex((r) => String(r.accountID) === String(profile.accountID));
        const above = idx > 0 ? board.slice(Math.max(0, idx - 5), idx) : [];
        const below = idx >= 0 ? board.slice(idx + 1, idx + 6) : board.slice(0, 5);
        const targetRank = Number(profile.rank ?? (idx >= 0 ? board[idx].rank : 0) ?? 0);
        const inner = [
            { type: 10, content: `### ${statMeta.icon} Global Leaderboard — ${statMeta.name}` },
            { type: 14, divider: true, spacing: 1 },
        ];
        if (above.length) {
            inner.push({ type: 10, content: above.map((p) => `${fmt(p.rank ?? '?')}. **${p.username}** — ${fmt(statMeta.val(p))} ${statMeta.icon}`).join('\n') });
            inner.push({ type: 14, divider: true, spacing: 1 });
        }
        const rankLine = targetRank > 0
            ? `### ${gp.rankEmoji(targetRank)} ${fmt(targetRank)}. ${profile.username}`
            : `### 🏅 ${profile.username}`;
        const targetText = [
            rankLine,
            `${em('star')} **${fmt(profile.stars)}** ${em('moon')} **${fmt(profile.moons)}**`,
            `${em('diamond')} **${fmt(profile.diamonds)}** ${em('usercoin')} **${fmt(profile.userCoins)}**`,
        ].join('\n');
        inner.push(thumbBuf
            ? { type: 9, components: [{ type: 10, content: targetText }], accessory: { type: 11, media: { url: 'attachment://gdicon.png' }, description: null, spoiler: false } }
            : { type: 10, content: targetText });
        if (below.length) {
            inner.push({ type: 14, divider: true, spacing: 1 });
            inner.push({ type: 10, content: below.map((p) => `${fmt(p.rank ?? '?')}. **${p.username}** — ${fmt(statMeta.val(p))} ${statMeta.icon}`).join('\n') });
        }
        const files = thumbBuf ? [new discord_js_1.AttachmentBuilder(thumbBuf, { name: 'gdicon.png' })] : [];
        await interaction.editReply({
            components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
            files,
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
        const fmt = (n) => Number(n || 0).toLocaleString('en-US');
        const inner = [
            { type: 10, content: `Niveles de **${profile?.username ?? username}**` },
            { type: 14, divider: true, spacing: 1 },
        ];
        for (const lv of levels) {
            const diffUrl = gp.buildDiffIconUrl(lv);
            const starStr = Number(lv.stars ?? 0) > 0 ? ` · ${em('star')} **${lv.stars}**` : '';
            const song = lv.songName ? `${em('music')} __${lv.songName}__ by ${lv.songAuthor || '?'}` : null;
            const content = [
                `### **__${lv.name}__** by ${lv.author || profile?.username || username}`,
                `${em('info')} ID: ${lv.id}${starStr} · ${lv.difficulty || 'NA'}`,
                `${em('download')} \`${fmt(lv.downloads)}\`  ${Number(lv.likes ?? 0) < 0 ? em('dislike') : em('like')} \`${fmt(lv.likes)}\`  ${em('clock')} ${lv.length || '?'}`,
                song,
            ].filter(Boolean).join('\n');
            inner.push({ type: 9, components: [{ type: 10, content }], accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false } });
            inner.push({ type: 14, divider: true, spacing: 1 });
        }
        await interaction.editReply({
            components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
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
        const numTag = level.dweNumber ? ` #${level.dweNumber}` : '';
        const badgeTitle = kind === 'daily'
            ? `${em('daily')} Daily${numTag}`
            : kind === 'weekly'
                ? `${em('weekly')} Weekly${numTag}`
                : `${em('event')} Event${numTag}`;
        const thumbUrl = await gp.fetchThumbUrl(level.id);
        await interaction.editReply(buildLevelCard(level, lang, { thumbUrl, badgeTitle, detailed }));
    }
}
