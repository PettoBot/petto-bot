"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendTestNotification = sendTestNotification;
exports.startGdNotifier = startGdNotifier;
exports.stopGdNotifier = stopGdNotifier;
// i18n-ignore-file: Background poller for Geometry Dash notifications (Rated, Daily, Weekly, Event) powered by Motor GP1.
// Written in TypeScript: `npm run build:ts` compiles it over src/utils/gdNotifier.js.
const discord_js_1 = require("discord.js");
const gp = require('../engines/gp');
const gdNotifyDb = require('../db/gdNotify');
const logger = require('./logger');
const { guildLanguage, formatNumber } = require('../i18n');
const POLL_MS = 60_000;
let timer = null;
let running = false;
const I18N = {
    en: {
        rated: 'New Rated Level',
        daily: 'New Daily Level',
        weekly: 'New Weekly Demon',
        event: 'New Event Level',
        by: 'by',
        description: 'Description',
        levelId: 'Level ID',
        profile: 'Profile',
        comments: 'Comments',
        lengths: { Tiny: 'Tiny', Short: 'Short', Medium: 'Medium', Long: 'Long', XL: 'XL', Platformer: 'Platformer' },
    },
    es: {
        rated: 'Nuevo nivel calificado',
        daily: 'Nuevo nivel diario',
        weekly: 'Nuevo Weekly Demon',
        event: 'Nuevo nivel de evento',
        by: 'por',
        description: 'Descripción',
        levelId: 'ID del nivel',
        profile: 'Perfil',
        comments: 'Comentarios',
        lengths: { Tiny: 'Muy corto', Short: 'Corto', Medium: 'Medio', Long: 'Largo', XL: 'XL', Platformer: 'Platformer' },
    },
    'pt-BR': {
        rated: 'Novo nível avaliado',
        daily: 'Novo nível diário',
        weekly: 'Novo Weekly Demon',
        event: 'Novo nível de evento',
        by: 'por',
        description: 'Descrição',
        levelId: 'ID do nível',
        profile: 'Perfil',
        comments: 'Comentários',
        lengths: { Tiny: 'Muito curto', Short: 'Curto', Medium: 'Médio', Long: 'Longo', XL: 'XL', Platformer: 'Platformer' },
    },
};
function stringsFor(lang) {
    return I18N[lang] ?? I18N.en;
}
function btnEmoji(key) {
    const raw = gp.gdEmoji(key);
    const m = raw.match(/^<a?:([^:]+):(\d+)>$/);
    if (m)
        return { name: m[1], id: m[2] };
    return raw ? { name: raw } : undefined;
}
function padBox(val) {
    return `\`\`${val.padStart(12)}\`\``;
}
async function fetchCreatorIconBuffer(level) {
    const query = level.accountID || level.author;
    if (!query || query === '-' || query === 'Unknown')
        return null;
    const profile = await gp.fetchGDProfile(String(query)).catch(() => null);
    if (!profile)
        return null;
    return gp.renderThumbIconBuffer(profile).catch(() => null);
}
function buildNotificationPayload(kind, level, bannerBuf, creatorIconBuf, lang, opts) {
    const em = gp.gdEmoji;
    const s = stringsFor(lang);
    const diffUrl = gp.buildDiffIconUrl(level);
    const numSuffix = level.dweNumber ? ` #${level.dweNumber}` : '';
    const title = kind === 'rated'
        ? `### ${em('ratedstar')} ${s.rated}`
        : kind === 'daily'
            ? `### ${em('daily')} ${s.daily}${numSuffix}`
            : kind === 'weekly'
                ? `### ${em('weekly')} ${s.weekly}${numSuffix}`
                : `### ${em('event')} ${s.event}${numSuffix}`;
    const dl = formatNumber(lang, Number(level.downloads ?? 0));
    const rawLikes = Number(level.likes ?? 0);
    const likeEm = rawLikes < 0 ? em('dislike') : em('like');
    const likes = formatNumber(lang, rawLikes);
    const rawLen = String(level.length || '?');
    const length = s.lengths[rawLen] ?? rawLen;
    const bodyLines = [
        `### __${level.name}__ ${s.by} ${level.author || 'Unknown'}`,
        opts.showDescription && level.description && level.description !== '(Sin descripción)' && level.description !== '(No description provided)'
            ? `**${s.description}:** ${String(level.description).slice(0, 220)}`
            : null,
        `${em('download')} ${padBox(dl)}`,
        `${likeEm} ${padBox(likes)}`,
        `${em('clock')} ${padBox(length)}`,
    ].filter(Boolean);
    const songLine = `${em('music')} __${level.songName || 'Official Song'}__ ${s.by} ${level.songAuthor || 'RobTop'}`;
    const footerLines = [
        `**${s.levelId}:** ${level.id}`,
        songLine,
    ];
    const inner = [
        { type: 10, content: title },
        { type: 14, divider: true, spacing: 1 },
    ];
    const files = [];
    if (opts.showBanner && bannerBuf) {
        files.push(new discord_js_1.AttachmentBuilder(bannerBuf, { name: 'gd_notify.png' }));
        inner.push({ type: 12, items: [{ media: { url: 'attachment://gd_notify.png' }, description: null, spoiler: false }] });
        inner.push({ type: 14, divider: true, spacing: 1 });
        if (creatorIconBuf) {
            files.push(new discord_js_1.AttachmentBuilder(creatorIconBuf, { name: 'gd_creator.png' }));
            inner.push({
                type: 9,
                accessory: { type: 11, media: { url: 'attachment://gd_creator.png' }, description: null, spoiler: false },
                components: [{ type: 10, content: bodyLines.join('\n') }],
            });
        }
        else {
            inner.push({ type: 10, content: bodyLines.join('\n') });
        }
    }
    else {
        inner.push({
            type: 9,
            accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false },
            components: [{ type: 10, content: bodyLines.join('\n') }],
        });
    }
    inner.push({ type: 14, divider: true, spacing: 2 }, { type: 10, content: footerLines.join('\n') });
    const components = [{ type: 17, accent_color: null, spoiler: false, components: inner }];
    if (opts.showButtons) {
        const buttons = [];
        if (level.author && level.author !== '-') {
            buttons.push({
                type: 2,
                style: 2,
                custom_id: `gd_btn:prof:${String(level.author).slice(0, 40)}`,
                label: s.profile,
                emoji: btnEmoji('gdprofile'),
            });
        }
        buttons.push({
            type: 2,
            style: 2,
            custom_id: `gd_btn:lcmt:${level.id}:0:0:${String(level.name || '').slice(0, 24)}`,
            label: s.comments,
            emoji: btnEmoji('comments'),
        });
        if (buttons.length)
            components.push({ type: 1, components: buttons });
    }
    return {
        components,
        files,
        flags: discord_js_1.MessageFlags.IsComponentsV2,
    };
}
async function postToChannel(client, channelId, payload, roleId) {
    const comps = [...payload.components];
    if (roleId)
        comps.unshift({ type: 10, content: `<@&${roleId}>` });
    const allowedMentions = roleId ? { roles: [roleId] } : { parse: [] };
    const cachedCh = client.channels?.cache?.get(channelId);
    if (cachedCh && typeof cachedCh.send === 'function') {
        await cachedCh.send({
            components: comps,
            files: payload.files,
            flags: payload.flags,
            allowedMentions,
        });
        return;
    }
    // Fallback to Discord REST API directly so guilds hosted on worker shards receive alerts from the primary poller.
    const restFiles = payload.files.map((f) => ({
        name: f.name || 'file.png',
        data: f.attachment,
    }));
    await client.rest.post(discord_js_1.Routes.channelMessages(channelId), {
        body: {
            components: comps,
            flags: payload.flags,
            allowed_mentions: allowedMentions,
        },
        files: restFiles.length ? restFiles : undefined,
    });
}
async function sendToSubscribers(client, kind, level, subs) {
    const needsBanner = subs.some((s) => s.showBanner);
    const [bannerBuf, creatorIconBuf] = await Promise.all([
        needsBanner
            ? gp.fetchThumbUrl(level.id).then((u) => (u && !u.endsWith('noThumb.png') ? gp.renderLevelBannerBuffer(level, u).catch(() => null) : null)).catch(() => null)
            : Promise.resolve(null),
        needsBanner ? fetchCreatorIconBuffer(level) : Promise.resolve(null),
    ]);
    for (const sub of subs) {
        try {
            const lang = await guildLanguage(sub.guildId).catch(() => 'en');
            const payload = buildNotificationPayload(kind, level, bannerBuf, creatorIconBuf, lang, {
                showBanner: sub.showBanner,
                showDescription: sub.showDescription,
                showButtons: sub.showButtons,
            });
            await postToChannel(client, sub.channelId, payload, sub.roleId);
        }
        catch (err) {
            logger.warn(`[GP1] gdNotifier send failed (guild=${sub.guildId}, ch=${sub.channelId}, kind=${kind}): ${err?.message || err}`);
        }
    }
}
async function dispatchRatedBatch(client, levels) {
    if (!levels.length)
        return;
    const prevRaw = await gdNotifyDb.getLastState('rated');
    const currentIds = levels.map((lv) => String(lv.id)).filter(Boolean);
    if (!currentIds.length)
        return;
    if (!prevRaw) {
        await gdNotifyDb.setLastState('rated', currentIds.join(','));
        return; // First boot seeds recent rated IDs without spamming old levels
    }
    const seen = new Set(prevRaw.split(',').map((s) => s.trim()).filter(Boolean));
    const fresh = levels.filter((lv) => lv.id && !seen.has(String(lv.id)));
    if (!fresh.length)
        return;
    const merged = [...currentIds, ...[...seen].filter((id) => !currentIds.includes(id))].slice(0, 30);
    await gdNotifyDb.setLastState('rated', merged.join(','));
    const subs = await gdNotifyDb.listSubscribedGuilds('rated');
    if (!subs.length)
        return;
    logger.info(`[GP1] gdNotifier: dispatching ${fresh.length} new rated level(s) to ${subs.length} guild(s).`);
    for (const lv of [...fresh].reverse()) {
        await sendToSubscribers(client, 'rated', lv, subs);
    }
}
async function dispatchKind(client, kind, key, level) {
    const prev = await gdNotifyDb.getLastState(kind);
    await gdNotifyDb.setLastState(kind, key);
    if (!prev || prev === key)
        return; // First boot seeds state without spamming old levels
    const subs = await gdNotifyDb.listSubscribedGuilds(kind);
    if (!subs.length)
        return;
    logger.info(`[GP1] gdNotifier: dispatching new ${kind} (${level.name || level.id}) to ${subs.length} guild(s).`);
    await sendToSubscribers(client, kind, level, subs);
}
async function pollOnce(client) {
    if (running)
        return;
    running = true;
    try {
        const [ratedList, daily, weekly, ev] = await Promise.all([
            gp.fetchLatestRated(10).catch(() => []),
            gp.fetchDWE('daily', 0).catch(() => null),
            gp.fetchDWE('weekly', 0).catch(() => null),
            gp.fetchDWE('event', 0).catch(() => null),
        ]);
        if (ratedList.length)
            await dispatchRatedBatch(client, ratedList);
        if (daily?.id)
            await dispatchKind(client, 'daily', `${daily.dweNumber || ''}:${daily.id}`, daily);
        if (weekly?.id)
            await dispatchKind(client, 'weekly', `${weekly.dweNumber || ''}:${weekly.id}`, weekly);
        if (ev?.id)
            await dispatchKind(client, 'event', `${ev.dweNumber || ''}:${ev.id}`, ev);
    }
    catch (err) {
        logger.warn(`[GP1] gdNotifier poll error: ${err?.message || err}`);
    }
    finally {
        running = false;
    }
}
async function sendTestNotification(client, guildId, kind, fallbackChannelId) {
    const cfg = await gdNotifyDb.getNotifyConfig(guildId);
    const channelMap = {
        rated: { ch: cfg.ratedChannelId, role: cfg.ratedRoleId },
        daily: { ch: cfg.dailyChannelId, role: cfg.dailyRoleId },
        weekly: { ch: cfg.weeklyChannelId, role: cfg.weeklyRoleId },
        event: { ch: cfg.eventChannelId, role: cfg.eventRoleId },
    };
    const targetChannelId = channelMap[kind].ch || fallbackChannelId || null;
    if (!targetChannelId)
        return { ok: false, reason: 'No hay canal configurado para este tipo de alerta.' };
    const level = kind === 'rated'
        ? (await gp.fetchLatestRated(1).catch(() => []))[0] ?? null
        : await gp.fetchDWE(kind, 0).catch(() => null);
    if (!level)
        return { ok: false, reason: 'No se pudo obtener el nivel más reciente desde Boomlings.' };
    const [bannerBuf, creatorIconBuf, lang] = await Promise.all([
        cfg.showBanner
            ? gp.fetchThumbUrl(level.id).then((u) => (u && !u.endsWith('noThumb.png') ? gp.renderLevelBannerBuffer(level, u).catch(() => null) : null)).catch(() => null)
            : Promise.resolve(null),
        cfg.showBanner ? fetchCreatorIconBuffer(level) : Promise.resolve(null),
        guildLanguage(guildId).catch(() => 'en'),
    ]);
    const payload = buildNotificationPayload(kind, level, bannerBuf, creatorIconBuf, lang, {
        showBanner: cfg.showBanner,
        showDescription: cfg.showDescription,
        showButtons: cfg.showButtons,
    });
    try {
        await postToChannel(client, targetChannelId, payload, channelMap[kind].role);
        return { ok: true, channelId: targetChannelId, levelName: String(level.name || level.id) };
    }
    catch (err) {
        logger.warn(`[GP1] gdNotifier test send failed (ch=${targetChannelId}): ${err?.message || err}`);
        return { ok: false, reason: `No pude enviar al canal (${err?.message || 'sin permisos'}).` };
    }
}
function startGdNotifier(client) {
    if (timer)
        return;
    setTimeout(() => { pollOnce(client).catch(() => { }); }, 25_000);
    timer = setInterval(() => { pollOnce(client).catch(() => { }); }, POLL_MS);
    if (typeof timer.unref === 'function')
        timer.unref();
    logger.info('[GP1] Geometry Dash notifier started (poll every 60s, batch 10 rated).');
}
function stopGdNotifier() {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
}
