"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.data = exports.guildScoped = exports.registerSlash = exports.GD_MODAL_PREFIX = exports.GD_SEL_PREFIX = exports.GD_BTN_PREFIX = void 0;
exports.execute = execute;
exports.handleGdButton = handleGdButton;
exports.handleGdSelect = handleGdSelect;
exports.handleGdModal = handleGdModal;
// i18n-ignore-file: Geometry Dash full command suite powered by Motor GP1 (Geometry Petto - Rust WASM).
// Written in TypeScript: `npm run build:ts` compiles it over src/commands/utility/gd.js.
const discord_js_1 = require("discord.js");
const crypto = require('node:crypto');
const gp = require('../../engines/gp');
const gdLinks = require('../../db/gdLinks');
const gdNotify = require('../../db/gdNotify');
const gdNotifier = require('../../utils/gdNotifier');
const { EMOJI } = require('../../utils/emojis');
const { formatNumber, languageOf } = require('../../i18n');
exports.GD_BTN_PREFIX = 'gd_btn:';
exports.GD_SEL_PREFIX = 'gd_sel:';
exports.GD_MODAL_PREFIX = 'gd_mod:';
const em = gp.gdEmoji;
const linkSessions = new Map();
const LINK_TTL_MS = 10 * 60_000;
function createLinkSession(discordUserId, profile) {
    const code = `PETTO-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const session = {
        discordUserId,
        accountId: String(profile.accountID),
        playerId: String(profile.playerID || ''),
        gdUsername: String(profile.username),
        code,
        expiresAt: Date.now() + LINK_TTL_MS,
    };
    linkSessions.set(discordUserId, session);
    return session;
}
function buildVerifyCard(session, note = '') {
    const lines = [
        `### ${em('player')} Verifica tu cuenta de Geometry Dash`,
        `Cuenta: **${session.gdUsername}** (\`${session.accountId}\`)`,
        '',
        '**1.** Abre tu perfil dentro de **Geometry Dash**.',
        '**2.** Publica un comentario en tu propio perfil con este código exacto:',
        `\`\`\`${session.code}\`\`\``,
        '**3.** Vuelve aquí y pulsa **Verificar**.',
        '',
        `-# El código vence <t:${Math.floor(session.expiresAt / 1000)}:R>. Cuando termines puedes borrar el comentario.`,
    ];
    if (note)
        lines.push('', note);
    return {
        components: [{
                type: 17,
                accent_color: null,
                spoiler: false,
                components: [
                    { type: 10, content: lines.join('\n') },
                    { type: 14, divider: true, spacing: 1 },
                    {
                        type: 1,
                        components: [
                            { type: 2, style: 3, custom_id: `${exports.GD_BTN_PREFIX}vcheck`, label: 'Verificar' },
                            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}vcancel`, label: 'Cancelar' },
                        ],
                    },
                ],
            }],
        flags: (discord_js_1.MessageFlags.IsComponentsV2 | discord_js_1.MessageFlags.Ephemeral),
        allowedMentions: { parse: [] },
    };
}
function btnEmoji(key) {
    const raw = em(key);
    const m = raw.match(/^<a?:([^:]+):(\d+)>$/);
    if (m)
        return { name: m[1], id: m[2] };
    return raw ? { name: raw } : undefined;
}
function padStat(n) {
    return String(Number(n || 0).toLocaleString('en-US')).padStart(7);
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
function statPair(e1Key, val1, e2Key, val2) {
    return `${em(e1Key)} \`${padStat(val1)}\`　 ${em(e2Key)} \`${padStat(val2)}\``;
}
function matchesRating(level, rating) {
    if (!rating)
        return true;
    if (rating === 'rated')
        return Number(level.stars ?? 0) > 0;
    if (rating === 'unrated')
        return Number(level.stars ?? 0) === 0;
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
// ─── Shared Rateon-style Payload Builders ────────────────────────────────────
async function buildLevelCard(level, lang, extra = {}) {
    const diffUrl = gp.buildDiffIconUrl(level);
    const bannerBuf = extra.thumbUrl && !extra.thumbUrl.endsWith('noThumb.png')
        ? await gp.renderLevelBannerBuffer(level, extra.thumbUrl).catch(() => null)
        : null;
    const tier = level.mythic ? '🔮 **Mythic** · ' : level.legendary ? '💫 **Legendary** · ' : level.epic ? '✨ **Epic** · ' : level.featured ? `${em('star')} **Featured** · ` : '';
    const stars = Number(level.stars ?? 0) > 0 ? `${em('star')} **${level.stars}**  ` : '';
    const dl = formatNumber(lang, Number(level.downloads ?? 0));
    const rawLikes = Number(level.likes ?? 0);
    const likeEmoji = rawLikes < 0 ? em('dislike') : em('like');
    const likes = formatNumber(lang, rawLikes);
    const aredl = extra.aredlRank != null ? `${em('demon')} **#${extra.aredlRank} AREDL** ([aredl.net](https://aredl.net/list/${level.id}))` : '';
    const headerParts = [`### __${level.name}__ by ${level.author || 'Unknown'}`];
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
        headerParts.push(aredl);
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
    const inner = [];
    const files = [];
    if (bannerBuf) {
        files.push(new discord_js_1.AttachmentBuilder(bannerBuf, { name: 'level_banner.png' }));
        inner.push({ type: 12, items: [{ media: { url: 'attachment://level_banner.png' }, description: null, spoiler: false }] });
        inner.push({ type: 14, divider: true, spacing: 1 });
        inner.push({ type: 10, content: headerParts.join('\n') });
    }
    else {
        inner.push({
            type: 9,
            accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false },
            components: [{ type: 10, content: headerParts.join('\n') }],
        });
    }
    inner.push({ type: 14, divider: true, spacing: 2 }, { type: 10, content: detailLines.join('\n') }, { type: 14, divider: true, spacing: 2 }, isNewgrounds ? songSection : songSection.components[0]);
    const buttons = [];
    if (extra.dweKind) {
        const idx = Math.max(0, extra.dweIndex ?? 0);
        const kindLabel = extra.dweKind === 'daily' ? 'Daily' : extra.dweKind === 'weekly' ? 'Weekly' : 'Event';
        const num = Number(level.dweNumber ?? 0);
        const prevLabel = num > 1 ? `${kindLabel} #${num - 1}` : `Prev ${kindLabel}`;
        buttons.push({
            type: 2, style: 2,
            custom_id: `${exports.GD_BTN_PREFIX}dwe:${extra.dweKind}:${idx + 1}`,
            label: `◀ ${prevLabel}`,
            disabled: num === 1,
        });
    }
    if (level.author && level.author !== '-') {
        buttons.push({
            type: 2, style: 2,
            custom_id: `${exports.GD_BTN_PREFIX}prof:${String(level.author).slice(0, 40)}`,
            label: 'Profile',
            emoji: btnEmoji('gdprofile'),
        });
    }
    buttons.push({
        type: 2, style: 2,
        custom_id: `${exports.GD_BTN_PREFIX}lcmt:${level.id}:0:0:${String(level.name || '').slice(0, 24)}`,
        label: 'Comments',
        emoji: btnEmoji('comments'),
    });
    if (extra.dweKind) {
        const idx = Math.max(0, extra.dweIndex ?? 0);
        const kindLabel = extra.dweKind === 'daily' ? 'Daily' : extra.dweKind === 'weekly' ? 'Weekly' : 'Event';
        const num = Number(level.dweNumber ?? 0);
        const nextLabel = num > 0 ? `${kindLabel} #${num + 1}` : `Next ${kindLabel}`;
        buttons.push({
            type: 2, style: 2,
            custom_id: `${exports.GD_BTN_PREFIX}dwe:${extra.dweKind}:${Math.max(0, idx - 1)}`,
            label: `${nextLabel} ▶`,
            disabled: idx === 0,
        });
    }
    return {
        components: [
            { type: 17, accent_color: null, spoiler: false, components: inner },
            ...(buttons.length ? [{ type: 1, components: buttons }] : []),
        ],
        files,
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
async function buildProfilePayload(profile, detailed = false) {
    const [{ thumb: thumbBuf, kit: iconBuf }, statsBuf] = await Promise.all([
        gp.renderProfileIcons(profile).catch(() => ({ thumb: null, kit: null })),
        detailed ? gp.renderDetailedStatsBuffer(profile).catch(() => null) : Promise.resolve(null),
    ]);
    const files = [];
    if (thumbBuf)
        files.push(new discord_js_1.AttachmentBuilder(thumbBuf, { name: 'thumb.png' }));
    if (iconBuf)
        files.push(new discord_js_1.AttachmentBuilder(iconBuf, { name: 'icons.png' }));
    if (statsBuf)
        files.push(new discord_js_1.AttachmentBuilder(statsBuf, { name: 'detailed.png' }));
    const modBadge = profile.moderator === 3
        ? `${em('modleaderboard')} `
        : profile.moderator === 2
            ? `${em('modelder')} `
            : profile.moderator === 1
                ? `${em('mod')} `
                : '';
    const rank = Number(profile.rank ?? 0);
    const rankVal = rank > 0 ? rank.toLocaleString('en-US') : '-';
    const statsLines = [
        statPair('star', profile.stars, 'moon', profile.moons),
        statPair('coin', profile.coins, 'usercoin', profile.userCoins),
        statPair('diamond', profile.diamonds, 'demon', profile.demons),
        `${em('cp')} \`${padStat(profile.cp)}\`　 ${gp.rankEmoji(rank)} \`${rankVal.padStart(7)}\``,
    ];
    if (statsBuf) {
        statsLines.push(statPair('daily', profile.classicLevelsCompleted?.daily || 0, 'weekly', profile.classicDemonsCompleted?.weekly || 0));
    }
    const header = `### ${modBadge}${profile.username}'s Profile\n${statsLines.join('\n')}`;
    const socials = [];
    if (profile.youtube)
        socials.push(`${em('youtube')} [YouTube](<https://youtube.com/channel/${profile.youtube}>)`);
    if (profile.twitter)
        socials.push(`${em('twitter')} [Twitter](<https://twitter.com/${profile.twitter}>)`);
    if (profile.twitch)
        socials.push(`${em('twitch')} [Twitch](<https://twitch.tv/${profile.twitch}>)`);
    const historyLabel = { all: 'Public', friends: 'Friends', off: 'Private' };
    const msgLabel = { all: 'All', friends: 'Friends', off: 'Disabled' };
    const groupLabel = { all: 'All', friends: 'Friends', off: 'Disabled' };
    const infoLines = [];
    if (profile.discord)
        infoLines.push(`${em('discord')} **Discord:** @${String(profile.discord).replace(/^@/, '')}`);
    infoLines.push(`${em('info')} **Account ID:** ${profile.accountID ?? '?'}`);
    infoLines.push(`${em('player')} **Player ID:** ${profile.playerID ?? '?'}`);
    if (Number(profile.followers ?? 0) > 0)
        infoLines.push(`${em('follower')} **Followers:** ${profile.followers}`);
    infoLines.push(`${em('comments')} **Comment History:** ${historyLabel[profile.commentHistory] ?? profile.commentHistory ?? 'Public'}`);
    infoLines.push(`${em('friends')} **Friend Requests:** ${profile.friendRequests ? 'Enabled' : 'Disabled'}`);
    infoLines.push(`${em('message')} **Private Messages:** ${msgLabel[profile.messages] ?? profile.messages ?? 'All'}`);
    if (profile.groupInvites)
        infoLines.push(`${em('group')} **Group Invites:** ${groupLabel[profile.groupInvites] ?? profile.groupInvites}`);
    const infoBlock = [socials.length ? socials.join('　　') : null, infoLines.join('\n')].filter(Boolean).join('\n\n');
    const inner = [
        thumbBuf
            ? { type: 9, accessory: { type: 11, media: { url: 'attachment://thumb.png' }, description: null, spoiler: false }, components: [{ type: 10, content: header }] }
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
    const profileButtons = [];
    if (profile.playerID) {
        profileButtons.push({
            type: 2, style: 2,
            custom_id: `${exports.GD_BTN_PREFIX}lvls:${profile.playerID}:0:${String(profile.username).slice(0, 28)}`,
            label: 'Levels',
            emoji: btnEmoji('levels'),
        });
    }
    if (profile.accountID) {
        profileButtons.push({
            type: 2, style: 2,
            custom_id: `${exports.GD_BTN_PREFIX}lists:${profile.accountID}:0:${String(profile.username).slice(0, 28)}`,
            label: 'Lists',
            emoji: btnEmoji('lists'),
        });
        if (profile.commentHistory !== 'off') {
            profileButtons.push({
                type: 2, style: 2,
                custom_id: `${exports.GD_BTN_PREFIX}acmt:${profile.accountID}:0:${String(profile.username).slice(0, 28)}`,
                label: 'Comments',
                emoji: btnEmoji('comments'),
            });
        }
    }
    return {
        components: [
            { type: 17, accent_color: null, spoiler: false, components: inner },
            ...(profileButtons.length ? [{ type: 1, components: profileButtons }] : []),
        ],
        files,
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
function buildSearchListPayload(levels, query, page, hasMore) {
    const inner = [
        { type: 10, content: `Search results for **"${query}"**` },
        { type: 14, divider: true, spacing: 1 },
    ];
    for (const lv of levels.slice(0, 5)) {
        const diffUrl = gp.buildDiffIconUrl(lv);
        const likeEm = Number(lv.likes ?? 0) < 0 ? em('dislike') : em('like');
        const song = lv.songName ? `${em('music')} __${lv.songName}__ by ${lv.songAuthor || '?'}` : null;
        const content = [
            `### **__${lv.name}__** by ${lv.author || '?'}`,
            `${em('info')} ID: ${lv.id}`,
            `${em('download')} \`${fmtCompact(lv.downloads)}\`  ${likeEm} \`${fmtCompact(lv.likes)}\``,
            `${em('clock')} ${lv.length || '?'}`,
            song,
        ].filter(Boolean).join('\n');
        inner.push({ type: 9, components: [{ type: 10, content }], accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false } });
        inner.push({ type: 14, divider: true, spacing: 1 });
    }
    inner.push({ type: 10, content: `Page ${page + 1} · Use the buttons below to navigate.` });
    const selectOpts = levels.slice(0, 5).map((lv) => ({
        label: String(lv.name || 'Level').slice(0, 100),
        value: String(lv.id),
        description: `${lv.difficulty || 'NA'}${Number(lv.stars ?? 0) > 0 ? ` · ${lv.stars}★` : ''} · ID ${lv.id}`.slice(0, 100),
        emoji: gp.gdDiffEmojiObj(lv.difficulty),
    }));
    const safeQ = query.replace(/:/g, ' ').slice(0, 40);
    const components = [{ type: 17, accent_color: null, spoiler: false, components: inner }];
    if (selectOpts.length) {
        components.push({
            type: 1,
            components: [{ type: 3, custom_id: `${exports.GD_SEL_PREFIX}lvl`, placeholder: 'Select a level...', min_values: 1, max_values: 1, options: selectOpts }],
        });
    }
    components.push({
        type: 1,
        components: [
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}srch:${Math.max(0, page - 1)}:${safeQ}`, label: '◀', disabled: page === 0 },
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}srch:${page + 1}:${safeQ}`, label: '▶', disabled: !hasMore },
        ],
    });
    return { components, files: [], flags: discord_js_1.MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
function buildLevelByPayload(levels, creatorName, playerId, page, hasMore) {
    const inner = [
        { type: 10, content: `Levels by **${creatorName}**` },
        { type: 14, divider: true, spacing: 1 },
    ];
    for (const lv of levels.slice(0, 5)) {
        const diffUrl = gp.buildDiffIconUrl(lv);
        const likeEm = Number(lv.likes ?? 0) < 0 ? em('dislike') : em('like');
        const song = lv.songName ? `${em('music')} __${lv.songName}__ by ${lv.songAuthor || '?'}` : null;
        const content = [
            `### **__${lv.name}__** by ${lv.author || creatorName}`,
            `${em('info')} ID: ${lv.id}`,
            `${em('download')} \`${fmtCompact(lv.downloads)}\`  ${likeEm} \`${fmtCompact(lv.likes)}\``,
            `${em('clock')} ${lv.length || '?'}`,
            song,
        ].filter(Boolean).join('\n');
        inner.push({ type: 9, components: [{ type: 10, content }], accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false } });
        inner.push({ type: 14, divider: true, spacing: 1 });
    }
    inner.push({ type: 10, content: `Page ${page + 1} · Use the buttons below to navigate.` });
    const selectOpts = levels.slice(0, 5).map((lv) => ({
        label: String(lv.name || 'Level').slice(0, 100),
        value: String(lv.id),
        description: `${lv.difficulty || 'NA'}${Number(lv.stars ?? 0) > 0 ? ` · ${lv.stars}★` : ''} · ID ${lv.id}`.slice(0, 100),
        emoji: gp.gdDiffEmojiObj(lv.difficulty),
    }));
    const safeUser = creatorName.slice(0, 28);
    const components = [{ type: 17, accent_color: null, spoiler: false, components: inner }];
    if (selectOpts.length) {
        components.push({
            type: 1,
            components: [{ type: 3, custom_id: `${exports.GD_SEL_PREFIX}lvl`, placeholder: 'Select a level...', min_values: 1, max_values: 1, options: selectOpts }],
        });
    }
    components.push({
        type: 1,
        components: [
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lvls:${playerId}:${Math.max(0, page - 1)}:${safeUser}`, label: '◀', disabled: page === 0 },
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}prof:${safeUser}`, label: 'Profile', emoji: btnEmoji('player') },
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lvls:${playerId}:${page + 1}:${safeUser}`, label: '▶', disabled: !hasMore },
        ],
    });
    return { components, files: [], flags: discord_js_1.MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
async function buildTop100Payload(rows, stat, page) {
    const PER_PAGE = 3;
    const totalPages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
    const safePage = Math.max(0, Math.min(totalPages - 1, page));
    const slice = rows.slice(safePage * PER_PAGE, safePage * PER_PAGE + PER_PAGE);
    const thumbs = await Promise.all(slice.map((p) => gp.renderThumbIconBuffer(p).catch(() => null)));
    const files = [];
    const inner = [
        { type: 10, content: `### ${stat === 'cp' ? em('cp') : em('star')} Top 100 Leaderboard${stat === 'cp' ? ' - Creators' : ''}` },
        { type: 14, divider: true, spacing: 1 },
    ];
    slice.forEach((p, i) => {
        const rank = Number(p.rank || safePage * PER_PAGE + i + 1);
        const thumb = thumbs[i];
        const fname = `top_${i}.png`;
        if (thumb)
            files.push(new discord_js_1.AttachmentBuilder(thumb, { name: fname }));
        const block = [
            `### ${gp.rankEmoji(rank)} ${p.username}`,
            statPair('star', p.stars, 'moon', p.moons),
            statPair('coin', p.coins, 'usercoin', p.userCoins),
            statPair('demon', p.demons, 'cp', p.cp),
        ].join('\n');
        inner.push(thumb
            ? { type: 9, components: [{ type: 10, content: block }], accessory: { type: 11, media: { url: `attachment://${fname}` }, description: null, spoiler: false } }
            : { type: 10, content: block });
        inner.push({ type: 14, divider: true, spacing: 1 });
    });
    inner.push({ type: 10, content: `Page ${safePage + 1}/${totalPages} · Use the buttons below to navigate.` });
    const selectOpts = slice.map((p) => ({
        label: String(p.username).slice(0, 100),
        value: String(p.username).slice(0, 100),
    }));
    const components = [{ type: 17, accent_color: null, spoiler: false, components: inner }];
    if (selectOpts.length) {
        components.push({
            type: 1,
            components: [{ type: 3, custom_id: `${exports.GD_SEL_PREFIX}prof`, placeholder: 'Open a profile...', min_values: 1, max_values: 1, options: selectOpts }],
        });
    }
    components.push({
        type: 1,
        components: [
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}top:${stat}:${Math.max(0, safePage - 1)}`, label: '◀', disabled: safePage === 0 },
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}top:${stat}:${Math.min(totalPages - 1, safePage + 1)}`, label: '▶', disabled: safePage >= totalPages - 1 },
        ],
    });
    return { components, files, flags: discord_js_1.MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
function buildLevelCommentsPayload(levelId, levelName, items, total, page, mode) {
    const PER_PAGE = 5;
    const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));
    const slice = items.slice(0, PER_PAGE);
    const inner = [
        { type: 10, content: `### ${em('comments')} __${levelName || `Level ${levelId}`}__ - Comments` },
        { type: 14, divider: true, spacing: 1 },
    ];
    for (const c of slice) {
        const likeEm = c.likes < 0 ? em('dislike') : em('like');
        const pct = c.percent > 0 ? ` (${c.percent}%)` : '';
        const ageStr = c.age ? `  ·  ${c.age} ago` : '';
        inner.push({
            type: 10,
            content: `**${c.author}**${pct}\n${c.text.slice(0, 220)}\n${likeEm} \`${String(c.likes).padStart(6)}\`${ageStr}`,
        });
        inner.push({ type: 14, divider: true, spacing: 1 });
    }
    inner.push({ type: 10, content: `Page ${page + 1}/${totalPages} · Use the buttons below to navigate.` });
    const authors = [...new Set(slice.map((c) => c.author).filter((a) => a && a !== 'Player'))];
    const safeName = levelName.slice(0, 24);
    const components = [{ type: 17, accent_color: null, spoiler: false, components: inner }];
    if (authors.length) {
        components.push({
            type: 1,
            components: [{
                    type: 3,
                    custom_id: `${exports.GD_SEL_PREFIX}prof`,
                    placeholder: 'Open a profile...',
                    min_values: 1,
                    max_values: 1,
                    options: authors.slice(0, 5).map((a) => ({ label: a.slice(0, 100), value: a.slice(0, 100) })),
                }],
        });
    }
    const nextMode = mode === 1 ? 0 : 1;
    components.push({
        type: 1,
        components: [
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lvl:${levelId}`, label: '◀ Back' },
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lcmt:${levelId}:${Math.max(0, page - 1)}:${mode}:${safeName}`, label: '◀', disabled: page === 0 },
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lcmt:${levelId}:0:${nextMode}:${safeName}`, label: mode === 1 ? 'Recent' : 'Top', emoji: btnEmoji(mode === 1 ? 'clock' : 'like') },
            { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lcmt:${levelId}:${page + 1}:${mode}:${safeName}`, label: '▶', disabled: page >= totalPages - 1 || slice.length < PER_PAGE },
        ],
    });
    return { components, files: [], flags: discord_js_1.MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
function buildAccountCommentsPayload(accountId, username, items, total, page) {
    const PER_PAGE = 5;
    const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));
    const slice = items.slice(0, PER_PAGE);
    const inner = [
        { type: 10, content: `### ${em('comments')} ${username} - Comments` },
        { type: 14, divider: true, spacing: 1 },
    ];
    for (const c of slice) {
        const likeEm = c.likes < 0 ? em('dislike') : em('like');
        const ageStr = c.age ? `  ·  ${c.age} ago` : '';
        inner.push({
            type: 10,
            content: `**${username}**\n${c.text.slice(0, 240)}\n${likeEm} \`${String(c.likes).padStart(6)}\`${ageStr}`,
        });
        inner.push({ type: 14, divider: true, spacing: 1 });
    }
    inner.push({ type: 10, content: `Page ${page + 1}/${totalPages} · Use the buttons below to navigate.` });
    const safeUser = username.slice(0, 28);
    return {
        components: [
            { type: 17, accent_color: null, spoiler: false, components: inner },
            {
                type: 1,
                components: [
                    { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}prof:${safeUser}`, label: '◀ Back' },
                    { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}acmt:${accountId}:${Math.max(0, page - 1)}:${safeUser}`, label: '◀', disabled: page === 0 },
                    { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}acmt:${accountId}:${page + 1}:${safeUser}`, label: '▶', disabled: page >= totalPages - 1 || slice.length < PER_PAGE },
                ],
            },
        ],
        files: [],
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
function buildListsPayload(accountId, username, items, page, hasMore) {
    const inner = [
        { type: 10, content: `### ${em('lists')} Lists by **${username}**` },
        { type: 14, divider: true, spacing: 1 },
    ];
    if (!items.length) {
        inner.push({ type: 10, content: 'This player has no public lists.' });
    }
    else {
        for (const ls of items.slice(0, 5)) {
            const likeEm = ls.likes < 0 ? em('dislike') : em('like');
            const lines = [
                `### **__${ls.name}__**`,
                ls.description ? ls.description.slice(0, 140) : null,
                `${em('info')} List ID: ${ls.id} · ${ls.levelIds.length} levels${ls.diamonds > 0 ? ` · ${em('diamond')} ${ls.diamonds}` : ''}`,
                `${em('download')} \`${fmtCompact(ls.downloads)}\`  ${likeEm} \`${fmtCompact(ls.likes)}\``,
            ].filter(Boolean);
            inner.push({ type: 10, content: lines.join('\n') });
            inner.push({ type: 14, divider: true, spacing: 1 });
        }
    }
    inner.push({ type: 10, content: `Page ${page + 1} · Use the buttons below to navigate.` });
    const safeUser = username.slice(0, 28);
    return {
        components: [
            { type: 17, accent_color: null, spoiler: false, components: inner },
            {
                type: 1,
                components: [
                    { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}prof:${safeUser}`, label: '◀ Back' },
                    { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lists:${accountId}:${Math.max(0, page - 1)}:${safeUser}`, label: '◀', disabled: page === 0 },
                    { type: 2, style: 2, custom_id: `${exports.GD_BTN_PREFIX}lists:${accountId}:${page + 1}:${safeUser}`, label: '▶', disabled: !hasMore },
                ],
            },
        ],
        files: [],
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
// ─── Slash Command Definition ────────────────────────────────────────────────
exports.registerSlash = true;
exports.guildScoped = true;
exports.data = new discord_js_1.SlashCommandBuilder()
    .setName('gd')
    .setDescription('Geometry Dash profiles, levels, global rank & daily/weekly/event - Motor GP1')
    .addSubcommand((sub) => sub.setName('profile')
    .setDescription('Show a Geometry Dash player profile and UHD icon kit')
    .addStringOption((opt) => opt.setName('username').setDescription('Geometry Dash username').setRequired(false).setMaxLength(50))
    .addUserOption((opt) => opt.setName('discord').setDescription('Discord member with a linked GD account').setRequired(false))
    .addBooleanOption((opt) => opt.setName('detailed').setDescription('Show extra profile details & privacy settings').setRequired(false)))
    .addSubcommand((sub) => sub.setName('link')
    .setDescription('Verify and link your Geometry Dash account without passwords'))
    .addSubcommand((sub) => sub.setName('unlink')
    .setDescription('Unlink your verified Geometry Dash account'))
    .addSubcommand((sub) => sub.setName('global')
    .setDescription('Show a player’s relative global leaderboard position')
    .addStringOption((opt) => opt.setName('username').setDescription('Geometry Dash username').setRequired(true).setMaxLength(50))
    .addStringOption((opt) => opt.setName('stat')
    .setDescription('Leaderboard stat')
    .setRequired(false)
    .addChoices({ name: 'Stars', value: 'stars' }, { name: 'Moons', value: 'moons' }, { name: 'Creator Points', value: 'cp' })))
    .addSubcommand((sub) => sub.setName('top-100')
    .setDescription('Show the Top 100 global Geometry Dash leaderboard')
    .addStringOption((opt) => opt.setName('stat')
    .setDescription('Leaderboard stat')
    .setRequired(false)
    .addChoices({ name: 'Stars', value: 'stars' }, { name: 'Creator Points', value: 'cp' })))
    .addSubcommand((sub) => sub.setName('search')
    .setDescription('Search a Geometry Dash level by name or ID')
    .addStringOption((opt) => opt.setName('query').setDescription('Level name or ID').setRequired(true).setMaxLength(80))
    .addBooleanOption((opt) => opt.setName('detailed').setDescription('Show extra level info (objects, orbs, version)').setRequired(false))
    .addStringOption((opt) => opt.setName('rating')
    .setDescription('Filter by rating')
    .setRequired(false)
    .addChoices({ name: 'Rated', value: 'rated' }, { name: 'Unrated', value: 'unrated' }, { name: 'Featured', value: 'featured' }, { name: 'Epic', value: 'epic' }, { name: 'Legendary', value: 'legendary' }, { name: 'Mythic', value: 'mythic' }, { name: 'Demon', value: 'demon' })))
    .addSubcommand((sub) => sub.setName('level-by')
    .setDescription('Show levels created by a Geometry Dash player')
    .addStringOption((opt) => opt.setName('username').setDescription('Geometry Dash creator username').setRequired(true).setMaxLength(50))
    .addStringOption((opt) => opt.setName('rating')
    .setDescription('Filter by rating')
    .setRequired(false)
    .addChoices({ name: 'Rated', value: 'rated' }, { name: 'Unrated', value: 'unrated' }, { name: 'Featured', value: 'featured' }, { name: 'Epic', value: 'epic' }, { name: 'Legendary', value: 'legendary' }, { name: 'Mythic', value: 'mythic' }, { name: 'Demon', value: 'demon' })))
    .addSubcommand((sub) => sub.setName('dwe')
    .setDescription('Show the current Daily, Weekly Demon, or Event level')
    .addStringOption((opt) => opt.setName('type')
    .setDescription('Daily, Weekly or Event')
    .setRequired(true)
    .addChoices({ name: 'Daily', value: 'daily' }, { name: 'Weekly Demon', value: 'weekly' }, { name: 'Event', value: 'event' }))
    .addBooleanOption((opt) => opt.setName('detailed').setDescription('Show extra level info').setRequired(false)))
    .addSubcommand((sub) => sub.setName('notify')
    .setDescription('Configure automatic Geometry Dash alerts (Rated, Daily, Weekly, Event)')
    .addStringOption((opt) => opt.setName('type')
    .setDescription('Alert type or view current status')
    .setRequired(true)
    .addChoices({ name: 'Rated Levels', value: 'rated' }, { name: 'Daily Level', value: 'daily' }, { name: 'Weekly Demon', value: 'weekly' }, { name: 'Event Level', value: 'event' }, { name: 'View Status', value: 'status' }))
    .addChannelOption((opt) => opt.setName('channel')
    .setDescription('Channel where alerts will be posted')
    .addChannelTypes(discord_js_1.ChannelType.GuildText, discord_js_1.ChannelType.GuildAnnouncement)
    .setRequired(false))
    .addRoleOption((opt) => opt.setName('role').setDescription('Optional role to mention on each alert').setRequired(false))
    .addBooleanOption((opt) => opt.setName('disable').setDescription('Disable this alert type').setRequired(false))
    .addBooleanOption((opt) => opt.setName('test').setDescription('Send a test alert right now with the latest level').setRequired(false)));
async function execute(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'link') {
        if (typeof interaction.showModal !== 'function') {
            await interaction.reply({ content: 'Usa `/gd link` como comando slash para abrir el formulario de verificación.', flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const existing = await gdLinks.getLinkByDiscord(interaction.user.id).catch(() => null);
        if (existing) {
            await interaction.reply({
                content: `Ya tienes vinculada tu cuenta de Geometry Dash **${existing.gdUsername}** (\`${existing.accountId}\`). Usa \`/gd unlink\` primero si quieres cambiarla.`,
                flags: discord_js_1.MessageFlags.Ephemeral,
            });
            return;
        }
        const modal = new discord_js_1.ModalBuilder()
            .setCustomId(`${exports.GD_MODAL_PREFIX}link`)
            .setTitle('Vincular cuenta de Geometry Dash')
            .addComponents(new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.TextInputBuilder()
            .setCustomId('gd_name')
            .setLabel('Tu username de Geometry Dash')
            .setPlaceholder('Escríbelo exactamente como sale en el juego')
            .setStyle(discord_js_1.TextInputStyle.Short)
            .setMinLength(3)
            .setMaxLength(20)
            .setRequired(true)));
        await interaction.showModal(modal);
        return;
    }
    if (sub === 'unlink') {
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const removed = await gdLinks.deleteLink(interaction.user.id).catch(() => false);
        linkSessions.delete(interaction.user.id);
        await interaction.editReply({
            content: removed
                ? 'Tu cuenta de Geometry Dash fue desvinculada correctamente.'
                : 'No tenías ninguna cuenta de Geometry Dash vinculada.',
        });
        return;
    }
    if (sub === 'notify') {
        const canManage = Boolean(interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.ManageGuild)
            || interaction.member?.permissions?.has?.(discord_js_1.PermissionFlagsBits.ManageGuild));
        if (!canManage) {
            await interaction.reply({ content: 'Necesitas el permiso **Gestionar servidor** para configurar las alertas de Geometry Dash.', flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        if (!interaction.guildId) {
            await interaction.reply({ content: 'Este comando solo se puede usar dentro de un servidor.', flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const kind = interaction.options.getString('type', true);
        const cfg = await gdNotify.getNotifyConfig(interaction.guildId);
        if (kind === 'status') {
            const fmtRow = (label, chId, roleId) => `**${label}:** ${chId ? `<#${chId}>` : 'Desactivado'}${chId && roleId ? ` (<@&${roleId}>)` : ''}`;
            const lines = [
                `### ${em('star')} Alertas de Geometry Dash`,
                fmtRow('Rated Levels', cfg.ratedChannelId, cfg.ratedRoleId),
                fmtRow('Daily Level', cfg.dailyChannelId, cfg.dailyRoleId),
                fmtRow('Weekly Demon', cfg.weeklyChannelId, cfg.weeklyRoleId),
                fmtRow('Event Level', cfg.eventChannelId, cfg.eventRoleId),
            ];
            await interaction.editReply({
                components: [{ type: 17, accent_color: null, spoiler: false, components: [{ type: 10, content: lines.join('\n') }] }],
                flags: discord_js_1.MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] },
            });
            return;
        }
        const disable = interaction.options.getBoolean('disable') ?? false;
        const isTest = interaction.options.getBoolean('test') ?? false;
        const channel = interaction.options.getChannel('channel');
        const role = interaction.options.getRole('role');
        if (isTest) {
            if (kind !== 'rated' && kind !== 'daily' && kind !== 'weekly' && kind !== 'event') {
                await interaction.editReply({ content: 'Elige `rated`, `daily`, `weekly` o `event` para enviar una prueba.' });
                return;
            }
            const res = await gdNotifier.sendTestNotification(interaction.client, interaction.guildId, kind, channel?.id ?? interaction.channelId);
            await interaction.editReply({
                content: res.ok
                    ? `${EMOJI.APPROVE} Alerta de prueba (**${kind}**: __${res.levelName}__) enviada en <#${res.channelId}>.`
                    : `${EMOJI.DENY} ${res.reason || 'No se pudo enviar la alerta de prueba.'}`,
                allowedMentions: { parse: [] },
            });
            return;
        }
        const keyMap = {
            rated: { ch: 'ratedChannelId', role: 'ratedRoleId', label: 'Rated Levels' },
            daily: { ch: 'dailyChannelId', role: 'dailyRoleId', label: 'Daily Level' },
            weekly: { ch: 'weeklyChannelId', role: 'weeklyRoleId', label: 'Weekly Demon' },
            event: { ch: 'eventChannelId', role: 'eventRoleId', label: 'Event Level' },
        };
        const target = keyMap[kind];
        if (!target) {
            await interaction.editReply({ content: 'Tipo de alerta no válido.' });
            return;
        }
        if (disable) {
            cfg[target.ch] = null;
            cfg[target.role] = null;
            await gdNotify.saveNotifyConfig(interaction.guildId, cfg);
            await interaction.editReply({ content: `${EMOJI.APPROVE} Alertas de **${target.label}** desactivadas.` });
            return;
        }
        const nextChannelId = channel?.id ?? cfg[target.ch] ?? interaction.channelId;
        cfg[target.ch] = nextChannelId;
        if (role)
            cfg[target.role] = role.id;
        await gdNotify.saveNotifyConfig(interaction.guildId, cfg);
        await interaction.editReply({
            content: `${EMOJI.APPROVE} Alertas de **${target.label}** activadas en <#${nextChannelId}>${cfg[target.role] ? ` con mención a <@&${cfg[target.role]}>` : ''}.`,
            allowedMentions: { parse: [] },
        });
        return;
    }
    await interaction.deferReply();
    const lang = await languageOf(interaction);
    if (sub === 'profile') {
        const rawUser = interaction.options.getString('username');
        const discordTarget = interaction.options.getUser('discord');
        const detailed = interaction.options.getBoolean('detailed') ?? false;
        let query = rawUser?.trim() || '';
        if (!query) {
            const targetId = discordTarget?.id || interaction.user.id;
            const linked = await gdLinks.getLinkByDiscord(targetId).catch(() => null);
            if (!linked) {
                await interaction.editReply({
                    content: discordTarget
                        ? `<@${discordTarget.id}> no tiene ninguna cuenta de Geometry Dash vinculada.`
                        : 'No tienes una cuenta vinculada todavía. Escribe un `username` o vincula la tuya con `/gd link`.',
                });
                return;
            }
            query = linked.accountId || linked.gdUsername;
        }
        const profile = await gp.fetchGDProfile(query);
        if (!profile) {
            await interaction.editReply({ content: `No se encontró el perfil de Geometry Dash \`${query}\`.` });
            return;
        }
        await interaction.editReply(await buildProfilePayload(profile, detailed));
        return;
    }
    if (sub === 'top-100') {
        const stat = (interaction.options.getString('stat') ?? 'stars');
        const rows = await gp.fetchTopLeaderboard(stat);
        if (!rows.length) {
            await interaction.editReply({ content: 'No se pudo obtener el Top 100 global.' });
            return;
        }
        await interaction.editReply(await buildTop100Payload(rows, stat, 0));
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
            { type: 10, content: `### ${statMeta.icon} Global Leaderboard` },
            { type: 14, divider: true, spacing: 1 },
        ];
        if (above.length) {
            inner.push({ type: 10, content: above.map((p) => `${fmt(p.rank ?? '?')}. **${p.username}** - ${fmt(statMeta.val(p))} ${statMeta.icon}`).join('\n') });
            inner.push({ type: 14, divider: true, spacing: 1 });
        }
        const rankLine = targetRank > 0
            ? `### ${gp.rankEmoji(targetRank)} ${fmt(targetRank)}. ${profile.username}`
            : `### ${gp.rankEmoji(0)} ${profile.username}`;
        const targetText = [
            rankLine,
            statPair('star', profile.stars, 'moon', profile.moons),
            statPair('coin', profile.coins, 'usercoin', profile.userCoins),
            statPair('demon', profile.demons, 'cp', profile.cp),
        ].join('\n');
        inner.push(thumbBuf
            ? { type: 9, components: [{ type: 10, content: targetText }], accessory: { type: 11, media: { url: 'attachment://gdicon.png' }, description: null, spoiler: false } }
            : { type: 10, content: targetText });
        if (below.length) {
            inner.push({ type: 14, divider: true, spacing: 1 });
            inner.push({ type: 10, content: below.map((p) => `${fmt(p.rank ?? '?')}. **${p.username}** - ${fmt(statMeta.val(p))} ${statMeta.icon}`).join('\n') });
        }
        const names = [...new Set([profile.username, ...above.map((p) => p.username), ...below.map((p) => p.username)].filter(Boolean))];
        const files = thumbBuf ? [new discord_js_1.AttachmentBuilder(thumbBuf, { name: 'gdicon.png' })] : [];
        await interaction.editReply({
            components: [
                { type: 17, accent_color: null, spoiler: false, components: inner },
                ...(names.length ? [{
                        type: 1,
                        components: [{
                                type: 3,
                                custom_id: `${exports.GD_SEL_PREFIX}prof`,
                                placeholder: 'Open a profile...',
                                min_values: 1,
                                max_values: 1,
                                options: names.slice(0, 10).map((n) => ({ label: String(n).slice(0, 100), value: String(n).slice(0, 100) })),
                            }],
                    }] : []),
            ],
            files,
            flags: discord_js_1.MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
        });
        return;
    }
    if (sub === 'search') {
        const query = interaction.options.getString('query', true).trim();
        const detailed = interaction.options.getBoolean('detailed') ?? false;
        const rating = interaction.options.getString('rating');
        const levels = await gp.searchGDLevels(query, { count: 10, page: 0 });
        const filtered = levels.filter((lv) => matchesRating(lv, rating));
        if (!filtered.length) {
            await interaction.editReply({ content: `No se encontró ningún nivel para \`${query}\`.` });
            return;
        }
        if (/^\d+$/.test(query) || filtered.length === 1) {
            const level = filtered[0];
            const [thumbUrl, aredlRank] = await Promise.all([
                gp.fetchThumbUrl(level.id),
                level.difficulty === 'Extreme Demon' ? gp.fetchAREDLRank(level.id) : Promise.resolve(null),
            ]);
            await interaction.editReply(await buildLevelCard(level, lang, { thumbUrl, aredlRank, detailed }));
            return;
        }
        await interaction.editReply(buildSearchListPayload(filtered.slice(0, 5), query, 0, filtered.length > 5 || levels.length >= 10));
        return;
    }
    if (sub === 'level-by') {
        const username = interaction.options.getString('username', true);
        const rating = interaction.options.getString('rating');
        const profile = await gp.fetchGDProfile(username);
        const raw = profile?.playerID
            ? await gp.searchGDLevels(username, { playerId: String(profile.playerID), count: 10, page: 0 })
            : await gp.searchGDLevels(username, { creator: true, count: 10, page: 0 });
        const filtered = raw.filter((lv) => matchesRating(lv, rating));
        if (!filtered.length) {
            await interaction.editReply({ content: `No se encontraron niveles creados por \`${username}\`.` });
            return;
        }
        await interaction.editReply(buildLevelByPayload(filtered.slice(0, 5), profile?.username ?? username, String(profile?.playerID ?? ''), 0, filtered.length > 5 || raw.length >= 10));
        return;
    }
    if (sub === 'dwe') {
        const kind = interaction.options.getString('type', true);
        const detailed = interaction.options.getBoolean('detailed') ?? false;
        const level = await gp.fetchDWE(kind, 0);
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
        await interaction.editReply(await buildLevelCard(level, lang, { thumbUrl, badgeTitle, detailed, dweKind: kind, dweIndex: 0 }));
    }
}
// ─── Interactive Button & Select Handlers ────────────────────────────────────
async function handleGdButton(interaction) {
    const raw = interaction.customId.slice(exports.GD_BTN_PREFIX.length);
    const parts = raw.split(':');
    const action = parts[0];
    const lang = await languageOf(interaction);
    await interaction.deferUpdate();
    if (action === 'vcheck') {
        const session = linkSessions.get(interaction.user.id);
        if (!session || Date.now() > session.expiresAt) {
            linkSessions.delete(interaction.user.id);
            await interaction.editReply({
                components: [{
                        type: 17, accent_color: null, spoiler: false,
                        components: [{ type: 10, content: 'El código de verificación venció. Ejecuta `/gd link` de nuevo.' }],
                    }],
                flags: discord_js_1.MessageFlags.IsComponentsV2,
            });
            return;
        }
        const { items } = await gp.fetchAccountCommentsPage(session.accountId, 0, { noCache: true });
        const found = items.some((c) => c.text.toUpperCase().includes(session.code.toUpperCase()));
        if (!found) {
            await interaction.editReply(buildVerifyCard(session, `${EMOJI.DENY} Todavía no veo el código en los comentarios recientes de tu perfil. Publícalo, espera 3 segundos y vuelve a pulsar **Verificar**.`));
            return;
        }
        await gdLinks.saveLink({
            discordUserId: interaction.user.id,
            accountId: session.accountId,
            playerId: session.playerId,
            gdUsername: session.gdUsername,
        });
        linkSessions.delete(interaction.user.id);
        await interaction.editReply({
            components: [{
                    type: 17, accent_color: null, spoiler: false,
                    components: [{
                            type: 10,
                            content: `### ${EMOJI.APPROVE} Cuenta vinculada\nTu cuenta de Geometry Dash **${session.gdUsername}** (\`${session.accountId}\`) quedó verificada. Ya puedes borrar el comentario de tu perfil.`,
                        }],
                }],
            flags: discord_js_1.MessageFlags.IsComponentsV2,
        });
        return;
    }
    if (action === 'vcancel') {
        linkSessions.delete(interaction.user.id);
        await interaction.editReply({
            components: [{
                    type: 17, accent_color: null, spoiler: false,
                    components: [{ type: 10, content: 'Verificación cancelada.' }],
                }],
            flags: discord_js_1.MessageFlags.IsComponentsV2,
        });
        return;
    }
    if (action === 'dwe') {
        const kind = (parts[1] === 'weekly' || parts[1] === 'event' ? parts[1] : 'daily');
        const index = Math.max(0, parseInt(parts[2] || '0', 10) || 0);
        const level = await gp.fetchDWE(kind, index);
        if (!level)
            return;
        const numTag = level.dweNumber ? ` #${level.dweNumber}` : '';
        const badgeTitle = kind === 'daily' ? `${em('daily')} Daily${numTag}` : kind === 'weekly' ? `${em('weekly')} Weekly${numTag}` : `${em('event')} Event${numTag}`;
        const thumbUrl = await gp.fetchThumbUrl(level.id);
        await interaction.editReply(await buildLevelCard(level, lang, { thumbUrl, badgeTitle, dweKind: kind, dweIndex: index }));
        return;
    }
    if (action === 'top') {
        const stat = (parts[1] === 'cp' ? 'cp' : 'stars');
        const page = Math.max(0, parseInt(parts[2] || '0', 10) || 0);
        const rows = await gp.fetchTopLeaderboard(stat);
        if (!rows.length)
            return;
        await interaction.editReply(await buildTop100Payload(rows, stat, page));
        return;
    }
    if (action === 'srch') {
        const page = Math.max(0, parseInt(parts[1] || '0', 10) || 0);
        const q = parts.slice(2).join(':');
        const apiPage = Math.floor((page * 5) / 10);
        const offset = (page * 5) % 10;
        const rawLevels = await gp.searchGDLevels(q, { count: 10, page: apiPage });
        const slice = rawLevels.slice(offset, offset + 5);
        if (!slice.length)
            return;
        await interaction.editReply(buildSearchListPayload(slice, q, page, rawLevels.length > offset + 5 || rawLevels.length >= 10));
        return;
    }
    if (action === 'lvls') {
        const playerId = parts[1] || '';
        const page = Math.max(0, parseInt(parts[2] || '0', 10) || 0);
        const uname = parts.slice(3).join(':') || playerId;
        const apiPage = Math.floor((page * 5) / 10);
        const offset = (page * 5) % 10;
        const rawLevels = await gp.searchGDLevels(uname, { playerId, count: 10, page: apiPage });
        const slice = rawLevels.slice(offset, offset + 5);
        if (!slice.length)
            return;
        const hasMore = rawLevels.length > offset + 5 || rawLevels.length >= 10;
        await interaction.editReply(buildLevelByPayload(slice, uname, playerId, page, hasMore));
        return;
    }
    if (action === 'lvl') {
        const levelId = parts[1] || '';
        const levels = await gp.searchGDLevels(levelId, { count: 1 });
        const level = levels[0];
        if (!level)
            return;
        const [thumbUrl, aredlRank] = await Promise.all([
            gp.fetchThumbUrl(level.id),
            level.difficulty === 'Extreme Demon' ? gp.fetchAREDLRank(level.id) : Promise.resolve(null),
        ]);
        await interaction.editReply(await buildLevelCard(level, lang, { thumbUrl, aredlRank, detailed: true }));
        return;
    }
    if (action === 'lcmt') {
        const levelId = parts[1] || '';
        const page = Math.max(0, parseInt(parts[2] || '0', 10) || 0);
        const mode = parseInt(parts[3] || '0', 10) === 1 ? 1 : 0;
        const levelName = parts.slice(4).join(':') || `Level ${levelId}`;
        const apiPage = Math.floor((page * 5) / 10);
        const offset = (page * 5) % 10;
        const { items, total } = await gp.fetchLevelCommentsPage(levelId, apiPage, mode);
        const slice = items.slice(offset, offset + 5);
        if (!slice.length)
            return;
        await interaction.editReply(buildLevelCommentsPayload(levelId, levelName, slice, total, page, mode));
        return;
    }
    if (action === 'lists') {
        const accountId = parts[1] || '';
        const page = Math.max(0, parseInt(parts[2] || '0', 10) || 0);
        const uname = parts.slice(3).join(':') || accountId;
        const apiPage = Math.floor((page * 5) / 10);
        const offset = (page * 5) % 10;
        const { items: rawLists, total } = await gp.fetchGDLists(accountId, apiPage);
        const slice = rawLists.slice(offset, offset + 5);
        const hasMore = (page + 1) * 5 < total || rawLists.length > offset + 5;
        await interaction.editReply(buildListsPayload(accountId, uname, slice, page, hasMore));
        return;
    }
    if (action === 'acmt') {
        const accountId = parts[1] || '';
        const page = Math.max(0, parseInt(parts[2] || '0', 10) || 0);
        const uname = parts.slice(3).join(':') || accountId;
        const apiPage = Math.floor((page * 5) / 10);
        const offset = (page * 5) % 10;
        const { items, total } = await gp.fetchAccountCommentsPage(accountId, apiPage);
        const slice = items.slice(offset, offset + 5);
        if (!slice.length)
            return;
        await interaction.editReply(buildAccountCommentsPayload(accountId, uname, slice, total, page));
        return;
    }
    if (action === 'stats') {
        const accountId = parts[1] || '';
        const profile = await gp.fetchGDProfile(accountId);
        if (!profile)
            return;
        await interaction.editReply(await buildProfilePayload(profile, true));
        return;
    }
    if (action === 'prof') {
        const target = parts.slice(1).join(':');
        const profile = await gp.fetchGDProfile(target);
        if (!profile)
            return;
        await interaction.editReply(await buildProfilePayload(profile, false));
    }
}
async function handleGdSelect(interaction) {
    const kind = interaction.customId.slice(exports.GD_SEL_PREFIX.length);
    const picked = interaction.values[0];
    if (!picked)
        return;
    const lang = await languageOf(interaction);
    await interaction.deferUpdate();
    if (kind === 'prof') {
        const profile = await gp.fetchGDProfile(picked);
        if (!profile)
            return;
        await interaction.editReply(await buildProfilePayload(profile, false));
        return;
    }
    if (kind === 'lvl') {
        const levels = await gp.searchGDLevels(picked, { count: 1 });
        const level = levels[0];
        if (!level)
            return;
        const [thumbUrl, aredlRank] = await Promise.all([
            gp.fetchThumbUrl(level.id),
            level.difficulty === 'Extreme Demon' ? gp.fetchAREDLRank(level.id) : Promise.resolve(null),
        ]);
        await interaction.editReply(await buildLevelCard(level, lang, { thumbUrl, aredlRank, detailed: true }));
    }
}
async function handleGdModal(interaction) {
    if (interaction.customId !== `${exports.GD_MODAL_PREFIX}link`)
        return;
    await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
    const existing = await gdLinks.getLinkByDiscord(interaction.user.id).catch(() => null);
    if (existing) {
        await interaction.editReply({ content: `Ya tienes vinculada tu cuenta **${existing.gdUsername}**. Usa \`/gd unlink\` primero si quieres cambiarla.` });
        return;
    }
    const name = interaction.fields.getTextInputValue('gd_name').trim();
    const profile = await gp.fetchGDProfile(name);
    if (!profile?.accountID) {
        await interaction.editReply({ content: `No se encontró ninguna cuenta registrada de Geometry Dash con el usuario \`${name}\`.` });
        return;
    }
    const takenBy = await gdLinks.getLinkByAccountId(String(profile.accountID)).catch(() => null);
    if (takenBy && takenBy.discordUserId !== interaction.user.id) {
        await interaction.editReply({ content: `La cuenta **${profile.username}** ya está vinculada a otro usuario de Discord.` });
        return;
    }
    const session = createLinkSession(interaction.user.id, profile);
    await interaction.editReply(buildVerifyCard(session));
}
