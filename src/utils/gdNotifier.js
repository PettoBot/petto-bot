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
const POLL_MS = 60_000;
let timer = null;
let running = false;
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
function buildNotificationPayload(kind, level, bannerBuf, opts) {
    const em = gp.gdEmoji;
    const diffUrl = gp.buildDiffIconUrl(level);
    const title = kind === 'rated'
        ? `### ${em('ratedstar')} New Rated Level`
        : kind === 'daily'
            ? `### ${em('daily')} New Daily Level${level.dweNumber ? ` #${level.dweNumber}` : ''}`
            : kind === 'weekly'
                ? `### ${em('weekly')} New Weekly Demon${level.dweNumber ? ` #${level.dweNumber}` : ''}`
                : `### ${em('event')} New Event Level${level.dweNumber ? ` #${level.dweNumber}` : ''}`;
    const dl = Number(level.downloads ?? 0).toLocaleString('en-US');
    const rawLikes = Number(level.likes ?? 0);
    const likeEm = rawLikes < 0 ? em('dislike') : em('like');
    const likes = rawLikes.toLocaleString('en-US');
    const length = String(level.length || '?');
    const bodyLines = [
        `### __${level.name}__ by ${level.author || 'Unknown'}`,
        opts.showDescription && level.description && level.description !== '(Sin descripción)' && level.description !== '(No description provided)'
            ? `**Description:** ${String(level.description).slice(0, 220)}`
            : null,
        `${em('download')} ${padBox(dl)}`,
        `${likeEm} ${padBox(likes)}`,
        `${em('clock')} ${padBox(length)}`,
    ].filter(Boolean);
    const songLine = `${em('music')} __${level.songName || 'Official Song'}__ by ${level.songAuthor || 'RobTop'}`;
    const footerLines = [
        `**Level ID:** ${level.id}`,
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
        inner.push({ type: 10, content: bodyLines.join('\n') });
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
                label: 'Profile',
                emoji: btnEmoji('gdprofile'),
            });
        }
        buttons.push({
            type: 2,
            style: 2,
            custom_id: `gd_btn:lcmt:${level.id}:0:0:${String(level.name || '').slice(0, 24)}`,
            label: 'Comments',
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
async function sendToSubscribers(client, kind, level, subs) {
    const needsBanner = subs.some((s) => s.showBanner);
    let bannerBuf = null;
    if (needsBanner) {
        const thumbUrl = await gp.fetchThumbUrl(level.id).catch(() => null);
        if (thumbUrl && !thumbUrl.endsWith('noThumb.png')) {
            bannerBuf = await gp.renderLevelBannerBuffer(level, thumbUrl).catch(() => null);
        }
    }
    for (const sub of subs) {
        try {
            const ch = client.channels?.cache?.get(sub.channelId) ?? await client.channels?.fetch?.(sub.channelId).catch(() => null);
            if (!ch || typeof ch.send !== 'function')
                continue;
            const payload = buildNotificationPayload(kind, level, bannerBuf, {
                showBanner: sub.showBanner,
                showDescription: sub.showDescription,
                showButtons: sub.showButtons,
            });
            const comps = [...payload.components];
            if (sub.roleId) {
                comps.unshift({ type: 10, content: `<@&${sub.roleId}>` });
            }
            await ch.send({
                components: comps,
                files: payload.files,
                flags: payload.flags,
                allowedMentions: sub.roleId ? { roles: [sub.roleId] } : { parse: [] },
            }).catch(() => { });
        }
        catch { }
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
    let bannerBuf = null;
    if (cfg.showBanner) {
        const thumbUrl = await gp.fetchThumbUrl(level.id).catch(() => null);
        if (thumbUrl && !thumbUrl.endsWith('noThumb.png')) {
            bannerBuf = await gp.renderLevelBannerBuffer(level, thumbUrl).catch(() => null);
        }
    }
    const ch = client.channels?.cache?.get(targetChannelId) ?? await client.channels?.fetch?.(targetChannelId).catch(() => null);
    if (!ch || typeof ch.send !== 'function')
        return { ok: false, reason: 'No tengo acceso para escribir en ese canal.' };
    const payload = buildNotificationPayload(kind, level, bannerBuf, {
        showBanner: cfg.showBanner,
        showDescription: cfg.showDescription,
        showButtons: cfg.showButtons,
    });
    const comps = [...payload.components];
    const roleId = channelMap[kind].role;
    if (roleId)
        comps.unshift({ type: 10, content: `<@&${roleId}>` });
    await ch.send({
        components: comps,
        files: payload.files,
        flags: payload.flags,
        allowedMentions: roleId ? { roles: [roleId] } : { parse: [] },
    });
    return { ok: true, channelId: targetChannelId, levelName: String(level.name || level.id) };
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
