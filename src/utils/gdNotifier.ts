// i18n-ignore-file: Background poller for Geometry Dash notifications (Rated, Daily, Weekly, Event) powered by Motor GP1.
// Written in TypeScript: `npm run build:ts` compiles it over src/utils/gdNotifier.js.
import { AttachmentBuilder, MessageFlags } from 'discord.js';
import type { GdNotifyKind } from '../db/gdNotify';
const gp = require('../engines/gp') as typeof import('../engines/gp');
const gdNotifyDb = require('../db/gdNotify') as typeof import('../db/gdNotify');
const logger = require('./logger') as { info(m: string): void; warn(m: string): void };

const POLL_MS = 3 * 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

async function buildNotificationPayload(kind: GdNotifyKind, level: Record<string, any>) {
  const em = gp.gdEmoji;
  const thumbUrl = await gp.fetchThumbUrl(level.id);
  const bannerBuf = thumbUrl && !thumbUrl.endsWith('noThumb.png')
    ? await gp.renderLevelBannerBuffer(level, thumbUrl).catch(() => null)
    : null;
  const diffUrl = gp.buildDiffIconUrl(level);

  const badge = kind === 'rated'
    ? `${em('star')} **New Rated Level!**`
    : kind === 'daily'
      ? `${em('daily')} **New Daily${level.dweNumber ? ` #${level.dweNumber}` : ''}!**`
      : kind === 'weekly'
        ? `${em('weekly')} **New Weekly Demon${level.dweNumber ? ` #${level.dweNumber}` : ''}!**`
        : `${em('event')} **New Event Level${level.dweNumber ? ` #${level.dweNumber}` : ''}!**`;

  const dl = Number(level.downloads ?? 0).toLocaleString('en-US');
  const likes = Number(level.likes ?? 0).toLocaleString('en-US');
  const headerLines = [
    badge,
    `### __${level.name}__ by ${level.author || 'Unknown'}`,
    level.description && level.description !== '(Sin descripción)' ? `**Description:** ${String(level.description).slice(0, 220)}` : null,
    `${em('download')} ${dl}  ·  ${em('like')} ${likes}  ·  ${em('clock')} ${level.length || '?'}`,
    `**Level ID:** \`${level.id}\` · **Difficulty:** ${level.difficulty || 'NA'}${Number(level.stars ?? 0) > 0 ? ` (${level.stars}★)` : ''}`,
  ].filter(Boolean);

  const inner: any[] = [];
  const files: AttachmentBuilder[] = [];
  if (bannerBuf) {
    files.push(new AttachmentBuilder(bannerBuf, { name: 'gd_notify.png' }));
    inner.push({ type: 12, items: [{ media: { url: 'attachment://gd_notify.png' }, description: null, spoiler: false }] });
    inner.push({ type: 14, divider: true, spacing: 1 });
    inner.push({ type: 10, content: headerLines.join('\n') });
  } else {
    inner.push({
      type: 9,
      accessory: { type: 11, media: { url: diffUrl }, description: null, spoiler: false },
      components: [{ type: 10, content: headerLines.join('\n') }],
    });
  }

  return {
    components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
    files,
    flags: MessageFlags.IsComponentsV2 as const,
  };
}

async function dispatchKind(client: any, kind: GdNotifyKind, key: string, level: Record<string, any>): Promise<void> {
  const prev = await gdNotifyDb.getLastState(kind);
  await gdNotifyDb.setLastState(kind, key);
  if (!prev || prev === key) return; // First boot seeds state without spamming old levels

  const subs = await gdNotifyDb.listSubscribedGuilds(kind);
  if (!subs.length) return;

  const basePayload = await buildNotificationPayload(kind, level);
  for (const sub of subs) {
    try {
      const ch = client.channels?.cache?.get(sub.channelId) ?? await client.channels?.fetch?.(sub.channelId).catch(() => null);
      if (!ch || typeof ch.send !== 'function') continue;
      const comps: any[] = [...basePayload.components];
      if (sub.roleId) {
        comps.unshift({ type: 10, content: `<@&${sub.roleId}>` });
      }
      await ch.send({
        components: comps,
        files: basePayload.files,
        flags: basePayload.flags,
        allowedMentions: sub.roleId ? { roles: [sub.roleId] } : { parse: [] },
      }).catch(() => {});
    } catch {}
  }
}

async function pollOnce(client: any): Promise<void> {
  if (running) return;
  running = true;
  try {
    const [ratedList, daily, weekly, ev] = await Promise.all([
      gp.fetchLatestRated(1).catch(() => []),
      gp.fetchDWE('daily', 0).catch(() => null),
      gp.fetchDWE('weekly', 0).catch(() => null),
      gp.fetchDWE('event', 0).catch(() => null),
    ]);
    if (ratedList[0]?.id) await dispatchKind(client, 'rated', String(ratedList[0].id), ratedList[0]);
    if (daily?.id) await dispatchKind(client, 'daily', `${daily.dweNumber ?? ''}:${daily.id}`, daily);
    if (weekly?.id) await dispatchKind(client, 'weekly', `${weekly.dweNumber ?? ''}:${weekly.id}`, weekly);
    if (ev?.id) await dispatchKind(client, 'event', `${ev.dweNumber ?? ''}:${ev.id}`, ev);
  } catch (err: any) {
    logger.warn(`[GP1] GD notifier poll failed: ${err?.message || err}`);
  } finally {
    running = false;
  }
}

export function startGdNotifier(client: any): void {
  if (timer) return;
  const first = setTimeout(() => { pollOnce(client).catch(() => {}); }, 25_000);
  first.unref?.();
  timer = setInterval(() => { pollOnce(client).catch(() => {}); }, POLL_MS);
  timer.unref?.();
  logger.info('[GP1] Geometry Dash notifier started (Rated / Daily / Weekly / Event).');
}

export function stopGdNotifier(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
