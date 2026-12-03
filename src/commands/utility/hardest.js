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
const { guildLanguage } = require('../../i18n');
exports.HARDEST_PREFIX = 'hardest_';
const em = gp.gdEmoji;
const PAGE_SIZE = 5;
function normLang(raw) {
    if (raw === 'es')
        return 'es';
    if (raw === 'pt-BR' || raw === 'pt')
        return 'pt-BR';
    return 'en';
}
const I18N = {
    en: {
        by: 'by',
        video: 'Video',
        screenshot: 'Screenshot',
        noProof: 'No proof',
        viewAredl: 'View on AREDL',
        proof: 'Proof',
        player: 'Player',
        level: 'Level',
        requestId: 'Request ID',
        topSubtitle: (l, p) => `Official Geometry Dash record ranking · **${l}** levels · **${p}** players`,
        noExtremesWithOthers: (n) => `No **Extreme Demons** recorded yet, but there are **${n}** record(s) in other difficulties.\nUse the buttons below to browse each category.`,
        emptyTop: 'No records on the Hardest List yet. Be the first with `/hardest enviar`!',
        topFooter: '-# Use `/hardest enviar` to submit your record or `/hardest update` to update it · Browse by difficulty:',
        page: 'Page',
        catSubtitle: (n) => `${n} level(s) recorded in this category.`,
        catEmpty: 'No entries in this category yet.',
        prev: 'Previous',
        next: 'Next',
        watchVideo: 'Watch video',
        viewShot: 'View screenshot',
        reviewTitle: (u) => `New Hardest submission · ${u ? 'Update' : 'New entry'}`,
        approve: 'Approve',
        reject: 'Reject',
        approvedHeading: 'New record approved on the Hardest List!',
        useSlash: (sub) => `Use \`/hardest ${sub}\` as a slash command to open the form.`,
        modalTitleNew: 'Submit to the Hardest List',
        modalTitleUpdate: 'Update your Hardest',
        modalGdUser: 'Your Geometry Dash username',
        modalGdUserPh: 'e.g. Riot',
        modalLevelId: 'Geometry Dash Level ID',
        modalLevelIdPh: 'e.g. 105219046',
        modalProgress: 'Video / proof URL (optional)',
        modalShot: 'Screenshot URL (optional)',
        adminOnly: 'Only administrators can use this subcommand.',
        channelSet: (id) => `Announcements channel set to <#${id}>.`,
        logSet: (id) => `Staff review channel set to <#${id}>.`,
        cannotSend: 'Could not send the message in this channel.',
        topPinned: 'Top Hardest List pinned and sorted with **GP1 Engine**.',
        listEmpty: 'The Hardest List is empty.',
        notFound: (id) => `No entry found with ID \`${id}\`.`,
        deleted: (id, name) => `Entry \`${id}\` (**${name}**) deleted.`,
        rankUpdated: (name, rank) => `**${name}** updated to **#${rank} AREDL**.`,
        resetDone: 'Hardest List reset.',
        idNumeric: 'The level ID must contain only numbers.',
        levelNotFound: (id) => `Could not find level \`${id}\` in Geometry Dash.`,
        unknown: 'Unknown',
        addedDirect: (name, diff) => `**${name}** (${diff}) added to the Hardest List.`,
        sentToStaff: (name, id) => `Your submission for **${name}** (\`${id}\`) was sent to staff for review.`,
        invalidUrl: 'Proof and screenshot links must be valid `http://` or `https://` URLs.',
        reviewSendFailed: 'Could not send your submission to the staff review channel. Please try again later or notify an admin.',
        adminReviewOnly: 'Only administrators can review submissions.',
        alreadyProcessed: 'That submission was already processed.',
        statusApproved: (uid) => `**Approved** by <@${uid}>.`,
        statusRejected: (uid) => `**Rejected** by <@${uid}>.`,
        lengths: { Tiny: 'Tiny', Short: 'Short', Medium: 'Medium', Long: 'Long', XL: 'XL', Platformer: 'Platformer' },
    },
    es: {
        by: 'por',
        video: 'Video',
        screenshot: 'Captura',
        noProof: 'Sin prueba',
        viewAredl: 'Ver en AREDL',
        proof: 'Prueba',
        player: 'Jugador',
        level: 'Nivel',
        requestId: 'ID de solicitud',
        topSubtitle: (l, p) => `Ranking oficial de récords de Geometry Dash · **${l}** niveles · **${p}** jugadores`,
        noExtremesWithOthers: (n) => `Todavía no hay **Extreme Demons** registrados, pero hay **${n}** récord(s) en otras dificultades.\nPulsa los botones de abajo para explorar cada categoría.`,
        emptyTop: 'Todavía no hay récords registrados en la Hardest List. ¡Sé el primero con `/hardest enviar`!',
        topFooter: '-# Usa `/hardest enviar` para registrar tu récord o `/hardest update` para actualizarlo · Explora por dificultad:',
        page: 'Página',
        catSubtitle: (n) => `${n} nivel(es) registrado(s) en esta categoría.`,
        catEmpty: 'No hay entradas en esta categoría todavía.',
        prev: 'Anterior',
        next: 'Siguiente',
        watchVideo: 'Ver video',
        viewShot: 'Ver captura',
        reviewTitle: (u) => `Nueva solicitud de Hardest · ${u ? 'Actualización' : 'Nuevo envío'}`,
        approve: 'Aprobar',
        reject: 'Rechazar',
        approvedHeading: '¡Nuevo récord aprobado en la Hardest List!',
        useSlash: (sub) => `Usa \`/hardest ${sub}\` como comando slash para abrir el formulario.`,
        modalTitleNew: 'Enviar a la Hardest List',
        modalTitleUpdate: 'Actualizar tu Hardest',
        modalGdUser: 'Tu usuario en Geometry Dash',
        modalGdUserPh: 'Ej: Riot',
        modalLevelId: 'ID del nivel en Geometry Dash',
        modalLevelIdPh: 'Ej: 105219046',
        modalProgress: 'Enlace del video / prueba (opcional)',
        modalShot: 'Enlace de captura (opcional)',
        adminOnly: 'Solo administradores pueden usar este subcomando.',
        channelSet: (id) => `Canal de anuncios configurado en <#${id}>.`,
        logSet: (id) => `Canal de revisión del staff configurado en <#${id}>.`,
        cannotSend: 'No pude enviar el mensaje en este canal.',
        topPinned: 'Top Hardest List fijado y ordenado con **Motor GP1**.',
        listEmpty: 'La Hardest List está vacía.',
        notFound: (id) => `No se encontró una entrada con ID \`${id}\`.`,
        deleted: (id, name) => `Entrada \`${id}\` (**${name}**) eliminada.`,
        rankUpdated: (name, rank) => `**${name}** actualizado a **#${rank} AREDL**.`,
        resetDone: 'Hardest List reiniciada.',
        idNumeric: 'El ID del nivel debe ser solo números.',
        levelNotFound: (id) => `No encontré el nivel \`${id}\` en Geometry Dash.`,
        unknown: 'Desconocido',
        addedDirect: (name, diff) => `**${name}** (${diff}) añadido a la Hardest List.`,
        sentToStaff: (name, id) => `Tu solicitud para **${name}** (\`${id}\`) fue enviada al staff para revisión.`,
        invalidUrl: 'Los enlaces de video y captura deben ser URLs válidas (`http://` o `https://`).',
        reviewSendFailed: 'No pude enviar tu solicitud al canal de revisión del staff. Intenta de nuevo o avisa a un administrador.',
        adminReviewOnly: 'Solo administradores pueden revisar solicitudes.',
        alreadyProcessed: 'Esa solicitud ya fue procesada.',
        statusApproved: (uid) => `**Aprobada** por <@${uid}>.`,
        statusRejected: (uid) => `**Rechazada** por <@${uid}>.`,
        lengths: { Tiny: 'Muy corto', Short: 'Corto', Medium: 'Medio', Long: 'Largo', XL: 'XL', Platformer: 'Platformer' },
    },
    'pt-BR': {
        by: 'por',
        video: 'Vídeo',
        screenshot: 'Captura',
        noProof: 'Sem prova',
        viewAredl: 'Ver na AREDL',
        proof: 'Prova',
        player: 'Jogador',
        level: 'Nível',
        requestId: 'ID da solicitação',
        topSubtitle: (l, p) => `Ranking oficial de recordes de Geometry Dash · **${l}** níveis · **${p}** jogadores`,
        noExtremesWithOthers: (n) => `Ainda não há **Extreme Demons** registrados, mas há **${n}** recorde(s) em outras dificuldades.\nUse os botões abaixo para explorar cada categoria.`,
        emptyTop: 'Ainda não há recordes na Hardest List. Seja o primeiro com `/hardest enviar`!',
        topFooter: '-# Use `/hardest enviar` para enviar seu recorde ou `/hardest update` para atualizar · Explore por dificuldade:',
        page: 'Página',
        catSubtitle: (n) => `${n} nível(is) registrado(s) nesta categoria.`,
        catEmpty: 'Nenhuma entrada nesta categoria ainda.',
        prev: 'Anterior',
        next: 'Próxima',
        watchVideo: 'Ver vídeo',
        viewShot: 'Ver captura',
        reviewTitle: (u) => `Nova solicitação de Hardest · ${u ? 'Atualização' : 'Novo envio'}`,
        approve: 'Aprovar',
        reject: 'Rejeitar',
        approvedHeading: 'Novo recorde aprovado na Hardest List!',
        useSlash: (sub) => `Use \`/hardest ${sub}\` como comando slash para abrir o formulário.`,
        modalTitleNew: 'Enviar para a Hardest List',
        modalTitleUpdate: 'Atualizar seu Hardest',
        modalGdUser: 'Seu usuário no Geometry Dash',
        modalGdUserPh: 'Ex: Riot',
        modalLevelId: 'ID do nível no Geometry Dash',
        modalLevelIdPh: 'Ex: 105219046',
        modalProgress: 'Link do vídeo / prova (opcional)',
        modalShot: 'Link da captura (opcional)',
        adminOnly: 'Apenas administradores podem usar este subcomando.',
        channelSet: (id) => `Canal de anúncios definido para <#${id}>.`,
        logSet: (id) => `Canal de revisão da staff definido para <#${id}>.`,
        cannotSend: 'Não foi possível enviar a mensagem neste canal.',
        topPinned: 'Top Hardest List fixado e ordenado com o **Motor GP1**.',
        listEmpty: 'A Hardest List está vazia.',
        notFound: (id) => `Nenhuma entrada encontrada com o ID \`${id}\`.`,
        deleted: (id, name) => `Entrada \`${id}\` (**${name}**) removida.`,
        rankUpdated: (name, rank) => `**${name}** atualizado para **#${rank} AREDL**.`,
        resetDone: 'Hardest List reiniciada.',
        idNumeric: 'O ID do nível deve conter apenas números.',
        levelNotFound: (id) => `Não encontrei o nível \`${id}\` no Geometry Dash.`,
        unknown: 'Desconhecido',
        addedDirect: (name, diff) => `**${name}** (${diff}) adicionado à Hardest List.`,
        sentToStaff: (name, id) => `Sua solicitação para **${name}** (\`${id}\`) foi enviada à staff para revisão.`,
        invalidUrl: 'Os links de vídeo e captura devem ser URLs válidas (`http://` ou `https://`).',
        reviewSendFailed: 'Não foi possível enviar sua solicitação ao canal de revisão da staff. Tente novamente ou avise um administrador.',
        adminReviewOnly: 'Apenas administradores podem revisar solicitações.',
        alreadyProcessed: 'Essa solicitação já foi processada.',
        statusApproved: (uid) => `**Aprovada** por <@${uid}>.`,
        statusRejected: (uid) => `**Rejeitada** por <@${uid}>.`,
        lengths: { Tiny: 'Muito curto', Short: 'Curto', Medium: 'Médio', Long: 'Longo', XL: 'XL', Platformer: 'Platformer' },
    },
};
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
function formatProofLinks(progressUrl, screenshotUrl, lang) {
    const s = I18N[lang];
    const parts = [];
    if (progressUrl)
        parts.push(`[${s.video}](<${progressUrl}>)`);
    if (screenshotUrl)
        parts.push(`[${s.screenshot}](<${screenshotUrl}>)`);
    return parts.join(' · ') || s.noProof;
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
function formatEntryLine(entry, pos, lang, isHero = false) {
    const s = I18N[lang];
    const medal = pos === 1 ? em('top1') : pos === 2 ? em('top2') : pos === 3 ? em('top3') : `**#${pos}**`;
    const dur = s.lengths[entry.length] || entry.length || '?';
    const mentions = entry.users.map((u) => `<@${u.user_id}>${u.gd_username ? ` \`${u.gd_username}\`` : ''}`).join(' | ');
    const links = entry.users.map((u) => formatProofLinks(u.progress_url, u.screenshot_url, lang)).join(' | ');
    const aredl = entry.difficulty === 'Extreme Demon'
        ? `${em('extremedemon')} [${entry.aredl_rank != null ? `**#${entry.aredl_rank} AREDL**` : s.viewAredl}](<https://aredl.net/list/${entry.level_id}>)`
        : null;
    if (isHero) {
        const dl = Number(entry.downloads || 0).toLocaleString('en-US').padStart(11);
        const lk = Number(entry.likes || 0).toLocaleString('en-US').padStart(11);
        return [
            `### ${medal} __${entry.level_name}__ ${s.by} ${entry.level_author}`,
            `${em('gdprofile')} ${mentions}`,
            `${em('download')} \`\`${dl}\`\`  ${em('like')} \`\`${lk}\`\``,
            `${em('clock')} \`\`${dur.padStart(11)}\`\`  ${em('info')} ID: \`${entry.level_id}\``,
            [aredl, `**${s.proof}:** ${links}`].filter(Boolean).join('  ·  '),
        ].join('\n');
    }
    return [
        `${medal} **__${entry.level_name}__** ${s.by} ${entry.level_author}`,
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
async function buildTopPayload(entries, guildName, lang, iconUrl) {
    const s = I18N[lang];
    const extremes = groupAndSort(entries.filter((e) => e.difficulty === 'Extreme Demon')).slice(0, 5);
    const allGrouped = groupAndSort(entries);
    const totalUnique = allGrouped.length;
    const totalPlayers = new Set(entries.map((e) => e.user_id)).size;
    const hero = extremes[0] ?? allGrouped[0] ?? null;
    const visuals = hero ? await fetchEntryVisuals(hero).catch(() => ({ bannerBuf: null, playerBuf: null })) : { bannerBuf: null, playerBuf: null };
    const files = [];
    const inner = [
        headerBlock(`### ${em('extremedemon')} ${guildName.toUpperCase()} - HARDEST LIST\n-# ${s.topSubtitle(totalUnique, totalPlayers)}`, iconUrl),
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
            content: totalUnique > 0 ? s.noExtremesWithOthers(totalUnique) : s.emptyTop,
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
                components: [{ type: 10, content: formatEntryLine(top1, 1, lang, true) }],
            });
        }
        else {
            inner.push({
                type: 9,
                accessory: { type: 11, media: { url: gp.buildDiffIconUrl(top1) }, description: null, spoiler: false },
                components: [{ type: 10, content: formatEntryLine(top1, 1, lang, true) }],
            });
        }
        if (extremes.length > 1) {
            inner.push({ type: 14, divider: true, spacing: 2 });
            extremes.slice(1).forEach((entry, idx) => {
                inner.push({
                    type: 9,
                    accessory: { type: 11, media: { url: gp.buildDiffIconUrl(entry) }, description: null, spoiler: false },
                    components: [{ type: 10, content: formatEntryLine(entry, idx + 2, lang, false) }],
                });
                if (idx < extremes.length - 2)
                    inner.push({ type: 14, divider: true, spacing: 1 });
            });
        }
    }
    inner.push({ type: 14, divider: true, spacing: 2 });
    inner.push({ type: 10, content: s.topFooter });
    inner.push(buildDiffButtonsRow(entries));
    return {
        components: [{ type: 17, accent_color: null, spoiler: false, components: inner }],
        files,
        flags: discord_js_1.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    };
}
async function buildDiffPagePayload(entries, diffKey, page, lang, iconUrl) {
    const s = I18N[lang];
    const diff = KEY_TO_DIFF[diffKey] || 'Extreme Demon';
    const sorted = groupAndSort(entries.filter((e) => e.difficulty === diff));
    const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
    const cur = Math.max(0, Math.min(page, totalPages - 1));
    const slice = sorted.slice(cur * PAGE_SIZE, (cur + 1) * PAGE_SIZE);
    const files = [];
    const inner = [
        headerBlock(`### ${DIFF_LABELS[diff] || diff}${totalPages > 1 ? ` - ${s.page} ${cur + 1}/${totalPages}` : ''}\n-# ${s.catSubtitle(sorted.length)}`, iconUrl),
        { type: 14, divider: true, spacing: 2 },
    ];
    if (!slice.length) {
        inner.push({ type: 10, content: s.catEmpty });
    }
    else {
        if (cur === 0 && slice[0]) {
            const bannerBuf = await fetchEntryBanner(slice[0]).catch(() => null);
            if (bannerBuf) {
                files.push(new discord_js_1.AttachmentBuilder(bannerBuf, { name: 'hardest_cat1.png' }));
                inner.push({ type: 12, items: [{ media: { url: 'attachment://hardest_cat1.png' }, description: null, spoiler: false }] });
                inner.push({ type: 14, divider: true, spacing: 1 });
            }
        }
        slice.forEach((entry, i) => {
            const pos = cur * PAGE_SIZE + i + 1;
            inner.push({
                type: 9,
                accessory: { type: 11, media: { url: gp.buildDiffIconUrl(entry) }, description: null, spoiler: false },
                components: [{ type: 10, content: formatEntryLine(entry, pos, lang, pos === 1) }],
            });
            if (i < slice.length - 1)
                inner.push({ type: 14, divider: true, spacing: 1 });
        });
    }
    if (totalPages > 1) {
        const btns = [
            { type: 2, style: 2, label: `◀ ${s.prev}`, custom_id: `hardest_page:${diffKey}:${Math.max(0, cur - 1)}`, disabled: cur === 0 },
            { type: 2, style: 2, label: `${s.next} ▶`, custom_id: `hardest_page:${diffKey}:${Math.min(totalPages - 1, cur + 1)}`, disabled: cur >= totalPages - 1 },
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
async function fetchEntryBanner(entry) {
    const levelForBanner = { ...entry, name: entry.level_name, author: entry.level_author };
    return gp.fetchThumbUrl(entry.level_id)
        .then((u) => (u && !u.endsWith('noThumb.png') ? gp.renderLevelBannerBuffer(levelForBanner, u).catch(() => null) : null))
        .catch(() => null);
}
async function fetchEntryVisuals(entry) {
    const [bannerBuf, playerBuf] = await Promise.all([
        fetchEntryBanner(entry),
        entry.gd_username
            ? gp.fetchGDProfile(entry.gd_username).then((p) => (p ? gp.renderThumbIconBuffer(p).catch(() => null) : null)).catch(() => null)
            : Promise.resolve(null),
    ]);
    return { bannerBuf, playerBuf };
}
function isValidHttpUrl(raw) {
    if (!raw)
        return false;
    try {
        const u = new URL(raw);
        return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
    }
    catch {
        return false;
    }
}
function proofLinkButtons(progressUrl, screenshotUrl, lang) {
    const s = I18N[lang];
    const btns = [];
    if (isValidHttpUrl(progressUrl)) {
        btns.push({ type: 2, style: 5, label: s.watchVideo, url: progressUrl });
    }
    if (isValidHttpUrl(screenshotUrl)) {
        btns.push({ type: 2, style: 5, label: s.viewShot, url: screenshotUrl });
    }
    return btns;
}
async function buildReviewPayload(entry, lang, statusLine) {
    const s = I18N[lang];
    const { bannerBuf, playerBuf } = statusLine
        ? { bannerBuf: null, playerBuf: null }
        : await fetchEntryVisuals(entry);
    const dur = s.lengths[entry.length] || entry.length || '?';
    const aredl = entry.aredl_rank ? ` · **#${entry.aredl_rank} AREDL**` : '';
    const linkBtns = proofLinkButtons(entry.progress_url, entry.screenshot_url, lang);
    const details = [
        `### __${entry.level_name}__ ${s.by} ${entry.level_author}`,
        `${em('gdprofile')} **${s.player}:** <@${entry.user_id}> (\`${entry.gd_username}\`)`,
        `${em('info')} **${s.level}:** \`${entry.level_id}\` · **${entry.difficulty}**${aredl}`,
        `${em('clock')} ${dur}  ·  ${em('download')} ${Number(entry.downloads || 0).toLocaleString('en-US')}  ·  ${em('like')} ${Number(entry.likes || 0).toLocaleString('en-US')}`,
        !linkBtns.length ? `**${s.proof}:** ${s.noProof}` : null,
        `-# ${s.requestId}: \`${entry.id}\``,
    ].filter(Boolean).join('\n');
    const files = [];
    const inner = [
        { type: 10, content: `### ${em('extremedemon')} ${s.reviewTitle(Boolean(entry.isUpdate))}` },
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
                { type: 2, style: 3, custom_id: `hardest_approve:${entry.id}`, label: s.approve },
                { type: 2, style: 4, custom_id: `hardest_reject:${entry.id}`, label: s.reject },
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
async function buildApprovedAnnouncementPayload(entry, lang) {
    const s = I18N[lang];
    const { bannerBuf, playerBuf } = await fetchEntryVisuals(entry);
    const aredl = entry.aredl_rank ? ` · **#${entry.aredl_rank} AREDL**` : '';
    const linkBtns = proofLinkButtons(entry.progress_url, entry.screenshot_url, lang);
    const details = [
        `### __${entry.level_name}__ ${s.by} ${entry.level_author}`,
        `${em('gdprofile')} <@${entry.user_id}> (\`${entry.gd_username}\`)`,
        `${em('info')} **Level ID:** \`${entry.level_id}\` · **${entry.difficulty}**${aredl}`,
    ].join('\n');
    const files = [];
    const inner = [
        { type: 10, content: `### ${em('top1')} ${s.approvedHeading}` },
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
    const lang = normLang(await guildLanguage(guild.id).catch(() => 'en'));
    const payload = await buildTopPayload(cfg.entries, guild.name, lang, guild.iconURL({ size: 128 }) || undefined);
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
    const lang = normLang(await guildLanguage(guildId).catch(() => 'en'));
    const s = I18N[lang];
    if (sub === 'enviar' || sub === 'update') {
        if (typeof interaction.showModal !== 'function') {
            await interaction.reply({ content: `${EMOJI.INFO} ${s.useSlash(sub)}`, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const linked = await gdLinks.getLinkByDiscord(interaction.user.id).catch(() => null);
        const gdInput = new discord_js_1.TextInputBuilder()
            .setCustomId('gd_username')
            .setLabel(s.modalGdUser)
            .setStyle(discord_js_1.TextInputStyle.Short)
            .setPlaceholder(s.modalGdUserPh)
            .setRequired(true)
            .setMaxLength(50);
        if (linked?.gdUsername)
            gdInput.setValue(linked.gdUsername);
        const modal = new discord_js_1.ModalBuilder()
            .setCustomId(sub === 'enviar' ? 'hardest_submit_new' : 'hardest_submit_update')
            .setTitle(sub === 'enviar' ? s.modalTitleNew : s.modalTitleUpdate);
        modal.addComponents(new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.TextInputBuilder().setCustomId('level_id').setLabel(s.modalLevelId).setStyle(discord_js_1.TextInputStyle.Short).setPlaceholder(s.modalLevelIdPh).setRequired(true).setMaxLength(12)), new discord_js_1.ActionRowBuilder().addComponents(gdInput), new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.TextInputBuilder().setCustomId('progress_url').setLabel(s.modalProgress).setStyle(discord_js_1.TextInputStyle.Short).setPlaceholder('https://youtu.be/...').setRequired(false).setMaxLength(200)), new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.TextInputBuilder().setCustomId('screenshot_url').setLabel(s.modalShot).setStyle(discord_js_1.TextInputStyle.Short).setPlaceholder('https://...').setRequired(false).setMaxLength(200)));
        await interaction.showModal(modal);
        return;
    }
    const canManage = Boolean(interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.Administrator)
        || interaction.member?.permissions?.has?.(discord_js_1.PermissionFlagsBits.Administrator));
    if (!canManage) {
        await interaction.reply({ content: `${EMOJI.DENY} ${s.adminOnly}`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    const cfg = await hardestDb.getHardestConfig(guildId);
    if (sub === 'canal') {
        const ch = interaction.options.getChannel('canal', true);
        cfg.channelId = ch.id;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await interaction.reply({ content: `${EMOJI.APPROVE} ${s.channelSet(ch.id)}`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    if (sub === 'log') {
        const ch = interaction.options.getChannel('canal', true);
        cfg.logChannelId = ch.id;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await interaction.reply({ content: `${EMOJI.APPROVE} ${s.logSet(ch.id)}`, flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    if (sub === 'topmsg') {
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const payload = await buildTopPayload(cfg.entries, interaction.guild.name, lang, interaction.guild.iconURL({ size: 128 }) || undefined);
        const posted = await interaction.channel?.send(payload).catch(() => null);
        if (!posted) {
            await interaction.editReply({ content: `${EMOJI.DENY} ${s.cannotSend}` });
            return;
        }
        cfg.topChannelId = interaction.channelId;
        cfg.topMessageId = posted.id;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await interaction.editReply({ content: `${EMOJI.APPROVE} ${s.topPinned}` });
        return;
    }
    if (sub === 'list') {
        if (!cfg.entries.length) {
            await interaction.reply({ content: s.listEmpty, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const sorted = groupAndSort(cfg.entries);
        const lines = sorted.slice(0, 30).map((e, i) => `**#${i + 1}** \`${e.id}\` - **${e.level_name}** (${e.difficulty}) - ${e.users.map((u) => `<@${u.user_id}>`).join(', ')}`);
        await interaction.reply({ content: `### Hardest List\n${lines.join('\n')}`, flags: discord_js_1.MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        return;
    }
    if (sub === 'delete') {
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const id = interaction.options.getString('id', true);
        const idx = cfg.entries.findIndex((e) => e.id === id);
        if (idx === -1) {
            await interaction.editReply({ content: `${EMOJI.DENY} ${s.notFound(id)}` });
            return;
        }
        const [removed] = cfg.entries.splice(idx, 1);
        await hardestDb.saveHardestConfig(guildId, cfg);
        await refreshPinnedTop(interaction.guild, cfg);
        await interaction.editReply({ content: `${EMOJI.APPROVE} ${s.deleted(id, removed.level_name)}` });
        return;
    }
    if (sub === 'rankset') {
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const id = interaction.options.getString('id', true);
        const rank = interaction.options.getInteger('rank', true);
        const entry = cfg.entries.find((e) => e.id === id);
        if (!entry) {
            await interaction.editReply({ content: `${EMOJI.DENY} ${s.notFound(id)}` });
            return;
        }
        entry.aredl_rank = rank;
        await hardestDb.saveHardestConfig(guildId, cfg);
        await refreshPinnedTop(interaction.guild, cfg);
        await interaction.editReply({ content: `${EMOJI.APPROVE} ${s.rankUpdated(entry.level_name, rank)}` });
        return;
    }
    if (sub === 'reset') {
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        cfg.entries = [];
        cfg.pending = {};
        await hardestDb.saveHardestConfig(guildId, cfg);
        await refreshPinnedTop(interaction.guild, cfg);
        await interaction.editReply({ content: `${EMOJI.APPROVE} ${s.resetDone}` });
    }
}
// ─── Interactive Modal & Button Handlers ─────────────────────────────────────
async function handleHardestModal(interaction) {
    if (!interaction.inGuild() || !interaction.guild)
        return;
    await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
    const lang = normLang(await guildLanguage(interaction.guild.id).catch(() => 'en'));
    const s = I18N[lang];
    const isUpdate = interaction.customId === 'hardest_submit_update';
    const levelIdRaw = interaction.fields.getTextInputValue('level_id').trim();
    const gdUsername = interaction.fields.getTextInputValue('gd_username').trim();
    const progressUrl = interaction.fields.getTextInputValue('progress_url').trim() || null;
    const screenshotUrl = interaction.fields.getTextInputValue('screenshot_url').trim() || null;
    if (!/^\d{1,12}$/.test(levelIdRaw)) {
        await interaction.editReply({ content: `${EMOJI.DENY} ${s.idNumeric}` });
        return;
    }
    if ((progressUrl && !isValidHttpUrl(progressUrl)) || (screenshotUrl && !isValidHttpUrl(screenshotUrl))) {
        await interaction.editReply({ content: `${EMOJI.DENY} ${s.invalidUrl}` });
        return;
    }
    const levels = await gp.searchGDLevels(levelIdRaw, { count: 1 });
    const level = levels[0];
    if (!level) {
        await interaction.editReply({ content: `${EMOJI.DENY} ${s.levelNotFound(levelIdRaw)}` });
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
        level_author: String(level.author || s.unknown),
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
        await interaction.editReply({ content: `${EMOJI.APPROVE} ${s.addedDirect(entry.level_name, entry.difficulty)}` });
        return;
    }
    cfg.pending[entryId] = entry;
    await hardestDb.saveHardestConfig(interaction.guild.id, cfg);
    const logCh = await interaction.guild.channels.fetch(cfg.logChannelId).catch(() => null);
    let sent = null;
    if (logCh && 'send' in logCh) {
        const reviewPayload = await buildReviewPayload(entry, lang);
        sent = await logCh.send(reviewPayload).catch(() => null);
    }
    if (!sent) {
        delete cfg.pending[entryId];
        await hardestDb.saveHardestConfig(interaction.guild.id, cfg).catch(() => { });
        await interaction.editReply({ content: `${EMOJI.DENY} ${s.reviewSendFailed}` });
        return;
    }
    await interaction.editReply({ content: `${EMOJI.APPROVE} ${s.sentToStaff(entry.level_name, entryId)}` });
}
async function handleHardestButton(interaction) {
    if (!interaction.inGuild() || !interaction.guild)
        return;
    const id = interaction.customId;
    const lang = normLang(await guildLanguage(interaction.guild.id).catch(() => 'en'));
    const s = I18N[lang];
    const cfg = await hardestDb.getHardestConfig(interaction.guild.id);
    if (id.startsWith('hardest_diff:')) {
        const [, diffKey, pageRaw] = id.split(':');
        await interaction.deferReply({ flags: discord_js_1.MessageFlags.Ephemeral });
        const payload = await buildDiffPagePayload(cfg.entries, diffKey, Number(pageRaw) || 0, lang, interaction.guild.iconURL({ size: 128 }) || undefined);
        await interaction.editReply({ components: payload.components, files: payload.files, flags: discord_js_1.MessageFlags.IsComponentsV2 });
        return;
    }
    if (id.startsWith('hardest_page:')) {
        const [, diffKey, pageRaw] = id.split(':');
        await interaction.deferUpdate();
        const payload = await buildDiffPagePayload(cfg.entries, diffKey, Number(pageRaw) || 0, lang, interaction.guild.iconURL({ size: 128 }) || undefined);
        await interaction.editReply({ components: payload.components, files: payload.files });
        return;
    }
    if (id.startsWith('hardest_approve:') || id.startsWith('hardest_reject:')) {
        if (!interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: `${EMOJI.DENY} ${s.adminReviewOnly}`, flags: discord_js_1.MessageFlags.Ephemeral });
            return;
        }
        const approved = id.startsWith('hardest_approve:');
        const entryId = id.split(':')[1];
        const pending = cfg.pending[entryId];
        if (!pending) {
            await interaction.reply({ content: `${EMOJI.DENY} ${s.alreadyProcessed}`, flags: discord_js_1.MessageFlags.Ephemeral });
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
                    const announcePayload = await buildApprovedAnnouncementPayload(pending, lang);
                    await ch.send(announcePayload).catch(() => { });
                }
            }
        }
        const statusLine = approved ? `${EMOJI.APPROVE} ${s.statusApproved(interaction.user.id)}` : `${EMOJI.DENY} ${s.statusRejected(interaction.user.id)}`;
        const donePayload = await buildReviewPayload(pending, lang, statusLine);
        await interaction.editReply({ components: donePayload.components, files: [] });
    }
}
