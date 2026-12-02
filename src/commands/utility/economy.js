"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.data = void 0;
exports.execute = execute;
// The server economy: every balance and transaction belongs to the current Discord server.
const discord_js_1 = require("discord.js");
const economy = require('../../db/serverEconomy');
const ne = require('../../engines/ne');
const { languageOf, formatNumber } = require('../../i18n');
const say = (content) => ({ content, flags: discord_js_1.MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const copy = {
    en: { off: 'The server economy is not enabled yet.', noAccess: 'This action is not available in this channel or for your role.', balance: 'Wallet: {wallet} · Bank: {bank}', cooldown: 'You can use this again {when}.', reward: 'You earned {amount} {currency}. Wallet: {wallet}.', loss: 'That did not go well. You lost {amount} {currency}. Wallet: {wallet}.', fail: 'That action could not be completed. Check your balance and try again.', daily: 'Daily reward', weekly: 'Weekly reward', work: 'Work', hustle: 'Hustle', beg: 'Beg', crime: 'Crime', rob: 'Robbery', paid: 'Transfer complete. The recipient received {amount}; fee: {fee}.', bank: 'Wallet: {wallet} · Bank: {bank} · Fee: {fee}', leaderboard: 'Server economy · Top balances', shop: 'Server shop', empty: 'There are no items for sale yet.', purchased: 'Purchased {item} for {price} {currency}.', roleFail: 'The purchase was refunded because Petto could not assign the reward role.', gameWin: 'You won {amount} {currency}.', gameLose: 'You lost {amount} {currency}.', gameDraw: 'It is a draw. Your bet was returned.', cooldownWait: 'in {minutes} minute(s)', conversionOff: 'This server has not enabled conversion to Ceramos.', conversionRate: 'You need at least {rate} {currency} for one Ceramo.', conversionBalance: 'You need {required} {currency} for the next Ceramo; your wallet has {wallet}.', conversionResult: 'Converted {coins} {currency} into {ceramos} Ceramos. Wallet: {wallet} · Ceramos balance: {balance}.' },
    es: { off: 'La economía del servidor todavía no está activada.', noAccess: 'Esta acción no está disponible en este canal o para tu rol.', balance: 'Cartera: {wallet} · Banco: {bank}', cooldown: 'Puedes volver a usarlo {when}.', reward: 'Ganaste {amount} {currency}. Cartera: {wallet}.', loss: 'No salió bien. Perdiste {amount} {currency}. Cartera: {wallet}.', fail: 'No se pudo completar la acción. Revisa tu saldo e inténtalo otra vez.', daily: 'Recompensa diaria', weekly: 'Recompensa semanal', work: 'Trabajo', hustle: 'Trabajo extra', beg: 'Pedir', crime: 'Crimen', rob: 'Robo', paid: 'Transferencia completada. La otra persona recibió {amount}; comisión: {fee}.', bank: 'Cartera: {wallet} · Banco: {bank} · Comisión: {fee}', leaderboard: 'Economía del servidor · Mayores saldos', shop: 'Tienda del servidor', empty: 'Todavía no hay artículos a la venta.', purchased: 'Compraste {item} por {price} {currency}.', roleFail: 'Se devolvió la compra porque Petto no pudo asignar el rol de recompensa.', gameWin: 'Ganaste {amount} {currency}.', gameLose: 'Perdiste {amount} {currency}.', gameDraw: 'Empate. Se devolvió tu apuesta.', cooldownWait: 'en {minutes} minuto(s)', conversionOff: 'Este servidor no activó la conversión a Céramos.', conversionRate: 'Necesitas al menos {rate} {currency} por cada Céramo.', conversionBalance: 'Necesitas {required} {currency} para obtener el próximo Céramo; tu cartera tiene {wallet}.', conversionResult: 'Convertiste {coins} {currency} en {ceramos} Céramos. Cartera: {wallet} · Saldo de Céramos: {balance}.' },
    pt: { off: 'A economia do servidor ainda não está ativada.', noAccess: 'Esta ação não está disponível neste canal ou para seu cargo.', balance: 'Carteira: {wallet} · Banco: {bank}', cooldown: 'Você pode usar novamente {when}.', reward: 'Você ganhou {amount} {currency}. Carteira: {wallet}.', loss: 'Não deu certo. Você perdeu {amount} {currency}. Carteira: {wallet}.', fail: 'Não foi possível concluir. Confira seu saldo e tente novamente.', daily: 'Recompensa diária', weekly: 'Recompensa semanal', work: 'Trabalho', hustle: 'Bico extra', beg: 'Pedir', crime: 'Crime', rob: 'Roubo', paid: 'Transferência concluída. A outra pessoa recebeu {amount}; taxa: {fee}.', bank: 'Carteira: {wallet} · Banco: {bank} · Taxa: {fee}', leaderboard: 'Economia do servidor · Maiores saldos', shop: 'Loja do servidor', empty: 'Ainda não há itens à venda.', purchased: 'Você comprou {item} por {price} {currency}.', roleFail: 'A compra foi reembolsada porque Petto não conseguiu atribuir o cargo.', gameWin: 'Você ganhou {amount} {currency}.', gameLose: 'Você perdeu {amount} {currency}.', gameDraw: 'Empate. Sua aposta foi devolvida.', cooldownWait: 'em {minutes} minuto(s)', conversionOff: 'Este servidor não ativou a conversão para Ceramos.', conversionRate: 'Você precisa de pelo menos {rate} {currency} por Ceramo.', conversionBalance: 'Você precisa de {required} {currency} para o próximo Ceramo; sua carteira tem {wallet}.', conversionResult: 'Você converteu {coins} {currency} em {ceramos} Ceramos. Carteira: {wallet} · Saldo de Ceramos: {balance}.' },
};
function msg(lang, key, vars = {}) { let value = copy[lang.startsWith('es') ? 'es' : lang.startsWith('pt') ? 'pt' : 'en'][key] ?? copy.en[key] ?? key; for (const [name, replacement] of Object.entries(vars))
    value = value.replaceAll(`{${name}}`, String(replacement)); return value; }
function messageFor(settings, lang, key, vars = {}, fallbackKey = key) {
    const raw = settings.messages[key];
    if (!raw)
        return msg(lang, fallbackKey, vars);
    // UnbelievaBoat-style random reply pool: separate variants with `||` and NE1 picks one fairly.
    const variants = raw.split('||').map((s) => s.trim()).filter(Boolean);
    const template = variants.length > 1 ? variants[ne.pickIndex(variants.length)] : (variants[0] ?? raw);
    const enriched = { symbol: settings.currency.symbol, currency: settings.currency.name, ...vars };
    return Object.entries(enriched).reduce((value, [name, replacement]) => value.replaceAll(`{${name}}`, String(replacement)), template).slice(0, 1800);
}
const money = (lang, value) => ne.formatCurrency(Math.max(0, Math.floor(value)), lang);
const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
exports.data = new discord_js_1.SlashCommandBuilder().setName('economy').setDescription('Use this server’s economy')
    .addSubcommand((sub) => sub.setName('balance').setDescription('Show a wallet and bank balance').addUserOption((option) => option.setName('member').setDescription('Member to check')))
    .addSubcommand((sub) => sub.setName('daily').setDescription('Claim your daily reward'))
    .addSubcommand((sub) => sub.setName('weekly').setDescription('Claim your weekly reward'))
    .addSubcommand((sub) => sub.setName('work').setDescription('Earn currency by working'))
    .addSubcommand((sub) => sub.setName('hustle').setDescription('Earn currency with a quick side job'))
    .addSubcommand((sub) => sub.setName('beg').setDescription('Ask for a small reward'))
    .addSubcommand((sub) => sub.setName('crime').setDescription('Take a risk for a reward'))
    .addSubcommand((sub) => sub.setName('rob').setDescription('Try to rob another member').addUserOption((option) => option.setName('member').setDescription('Target member').setRequired(true)))
    .addSubcommand((sub) => sub.setName('pay').setDescription('Send currency to another member').addUserOption((option) => option.setName('member').setDescription('Recipient').setRequired(true)).addIntegerOption((option) => option.setName('amount').setDescription('Amount to send').setRequired(true).setMinValue(1)))
    .addSubcommand((sub) => sub.setName('deposit').setDescription('Move wallet currency into your bank').addIntegerOption((option) => option.setName('amount').setDescription('Amount to deposit').setRequired(true).setMinValue(1)))
    .addSubcommand((sub) => sub.setName('withdraw').setDescription('Move bank currency into your wallet').addIntegerOption((option) => option.setName('amount').setDescription('Amount to withdraw').setRequired(true).setMinValue(1)))
    .addSubcommand((sub) => sub.setName('convert').setDescription('Convert server currency into global Ceramos').addIntegerOption((option) => option.setName('amount').setDescription('Coins to convert; leave blank to convert the maximum').setMinValue(5_000).setMaxValue(1_000_000_000_000)))
    .addSubcommand((sub) => sub.setName('leaderboard').setDescription('Show this server’s richest members'))
    .addSubcommand((sub) => sub.setName('shop').setDescription('Browse this server’s shop'))
    .addSubcommand((sub) => sub.setName('buy').setDescription('Buy an item from this server’s shop').addIntegerOption((option) => option.setName('item_id').setDescription('Item ID').setRequired(true).setMinValue(1)).addStringOption((option) => option.setName('coupon').setDescription('Optional discount code')))
    .addSubcommand((sub) => sub.setName('play').setDescription('Play a server economy game').addStringOption((option) => option.setName('game').setDescription('Choose a game').setRequired(true).addChoices({ name: 'Coin flip', value: 'coinflip' }, { name: 'Slots', value: 'slots' }, { name: 'Roulette', value: 'roulette' }, { name: 'Blackjack', value: 'blackjack' }, { name: 'Lottery', value: 'lottery' }, { name: 'Cockfight', value: 'cockfight' }, { name: 'Rock paper scissors', value: 'rps' }, { name: 'Tic-tac-toe', value: 'tictactoe' })).addIntegerOption((option) => option.setName('bet').setDescription('Your bet').setRequired(true).setMinValue(1)));
function allowed(settings, member, channelId) {
    if (settings.access.blockedChannelIds.includes(channelId))
        return false;
    const roleIds = [...(member?.roles?.cache?.keys?.() ?? [])].filter((id) => id !== member?.guild.id);
    const configured = settings.access.blockedRoleIds;
    if (!configured.length)
        return true;
    const matches = configured.some((id) => roleIds.includes(id));
    return settings.access.mode === 'restricted' ? matches : !matches;
}
async function execute(interaction) {
    if (!interaction.inGuild() || !interaction.guildId) {
        await interaction.reply(say('This command only works in a server.'));
        return;
    }
    const lang = await languageOf(interaction);
    const guildId = interaction.guildId;
    const userId = interaction.user.id;
    const config = await economy.getEconomy(guildId);
    const send = (payload) => {
        if (!config.settings.presentation.embeds || !payload.content)
            return interaction.reply(payload);
        const presentation = config.settings.presentation;
        const embed = new discord_js_1.EmbedBuilder().setDescription(payload.content.slice(0, 4096)).setColor(Number.parseInt(presentation.color.slice(1), 16));
        if (presentation.title)
            embed.setTitle(presentation.title);
        if (presentation.footer)
            embed.setFooter({ text: presentation.footer.slice(0, 2048) });
        const { content: _content, ...options } = payload;
        return interaction.reply({ ...options, embeds: [embed] });
    };
    if (!config.enabled) {
        await send(say(msg(lang, 'off')));
        return;
    }
    const member = interaction.member;
    if (!allowed(config.settings, member, interaction.channelId ?? '')) {
        await send(say(msg(lang, 'noAccess')));
        return;
    }
    const currency = config.settings.currency;
    const action = interaction.options.getSubcommand();
    if (action === 'convert') {
        const conversion = config.settings.ceramosConversion;
        if (!conversion.enabled) {
            await send(say(msg(lang, 'conversionOff')));
            return;
        }
        const amount = interaction.options.getInteger('amount');
        const rate = Math.max(5_000, conversion.coinsPerCeramo);
        if (amount !== null && amount < rate) {
            await send(say(msg(lang, 'conversionRate', { rate: money(lang, rate), currency: `${currency.name} ${currency.symbol}` })));
            return;
        }
        const balance = await economy.getBalance(guildId, userId);
        if (balance.wallet < rate) {
            await send(say(msg(lang, 'conversionBalance', { required: money(lang, rate), currency: `${currency.name} ${currency.symbol}`, wallet: money(lang, balance.wallet) })));
            return;
        }
        const result = await economy.convertCoinsToCeramos(guildId, userId, amount);
        if (!result.ok) {
            const latest = await economy.getBalance(guildId, userId);
            await send(say(msg(lang, 'conversionBalance', { required: money(lang, rate), currency: `${currency.name} ${currency.symbol}`, wallet: money(lang, latest.wallet) })));
            return;
        }
        await send(say(msg(lang, 'conversionResult', {
            coins: money(lang, result.coinsSpent ?? 0), currency: `${currency.name} ${currency.symbol}`,
            ceramos: money(lang, result.ceramos ?? 0), wallet: money(lang, result.wallet ?? 0), balance: money(lang, result.ceramoBalance ?? 0),
        })));
        return;
    }
    if (action === 'balance') {
        const target = interaction.options.getUser('member') ?? interaction.user;
        const balance = await economy.getBalance(guildId, target.id);
        const customBal = config.settings.messages.balance;
        const text = customBal
            ? messageFor(config.settings, lang, 'balance', { wallet: money(lang, balance.wallet), bank: money(lang, balance.bank), user: `<@${target.id}>` })
            : `${msg(lang, 'balance', { wallet: money(lang, balance.wallet), bank: money(lang, balance.bank) })} ${currency.symbol}`;
        await send(say(text));
        return;
    }
    if (action === 'daily' || action === 'weekly' || action === 'work' || action === 'hustle' || action === 'beg' || action === 'crime') {
        const rule = config.settings.rewards[action];
        if (!rule?.enabled) {
            await send(say(msg(lang, 'fail')));
            return;
        }
        await economy.getBalance(guildId, userId);
        const rolled = ne.rollPayout(rule.min, Math.max(rule.min, rule.max), rule.successChance, rule.loseMin, Math.max(rule.loseMin, rule.loseMax));
        const success = rolled > 0 || (rolled === 0 && rule.successChance >= 100);
        const amount = Math.abs(rolled);
        const result = await economy.resolveRiskReward(guildId, userId, action, amount, amount, success, rule.cooldownSeconds);
        if (!result.ok) {
            const when = result.retryAt ? msg(lang, 'cooldownWait', { minutes: Math.max(1, Math.ceil((new Date(result.retryAt).getTime() - Date.now()) / 60_000)) }) : '';
            const cdText = when ? messageFor(config.settings, lang, 'cooldown', { when, user: `<@${userId}>` }) : msg(lang, 'fail');
            await send(say(cdText));
            return;
        }
        const text = messageFor(config.settings, lang, success ? action : `${action}Failed`, { amount: money(lang, amount), currency: currency.name, wallet: money(lang, Number(result.wallet ?? 0)), user: `<@${userId}>` }, success ? 'reward' : 'loss');
        await send(say(config.settings.messages[success ? action : `${action}Failed`] ? text : `${text} ${currency.symbol}`));
        return;
    }
    if (action === 'rob') {
        const target = interaction.options.getUser('member', true);
        if (target.bot || target.id === userId) {
            await send(say(msg(lang, 'fail')));
            return;
        }
        const [robberBal, targetBal] = await Promise.all([economy.getBalance(guildId, userId), economy.getBalance(guildId, target.id)]);
        const rule = config.settings.rewards.rob;
        if (!rule.enabled) {
            await send(say(msg(lang, 'fail')));
            return;
        }
        const rolled = ne.rollRobbery(robberBal.wallet, targetBal.wallet, rule.successChance, rule.min, Math.max(rule.min, rule.max), rule.loseMin, Math.max(rule.loseMin, rule.loseMax));
        const success = rolled > 0;
        const stealAmt = success ? rolled : 0;
        const fineAmt = success ? 0 : Math.abs(rolled);
        const result = await economy.resolveRobbery(guildId, userId, target.id, stealAmt, fineAmt, success, rule.cooldownSeconds);
        if (!result.ok) {
            const when = result.retryAt ? msg(lang, 'cooldownWait', { minutes: Math.max(1, Math.ceil((new Date(result.retryAt).getTime() - Date.now()) / 60_000)) }) : '';
            await send(say(when ? messageFor(config.settings, lang, 'cooldown', { when, user: `<@${userId}>` }) : msg(lang, 'fail')));
            return;
        }
        const text = messageFor(config.settings, lang, success ? 'rob' : 'robFailed', { amount: money(lang, success ? stealAmt : fineAmt), currency: currency.name, wallet: money(lang, Number(result.wallet ?? 0)), user: `<@${userId}>`, target: `<@${target.id}>` }, success ? 'reward' : 'loss');
        await send(say(config.settings.messages[success ? 'rob' : 'robFailed'] ? text : `${text} ${currency.symbol}`));
        return;
    }
    if (action === 'pay') {
        const target = interaction.options.getUser('member', true);
        const amount = interaction.options.getInteger('amount', true);
        if (target.bot || target.id === userId) {
            await send(say(msg(lang, 'fail')));
            return;
        }
        await Promise.all([economy.getBalance(guildId, userId), economy.getBalance(guildId, target.id)]);
        const paid = await economy.moveMoney(guildId, userId, target.id, amount, 'transfer', config.settings.bank.payTax);
        await send(say(paid.ok ? messageFor(config.settings, lang, 'transfer', { amount: money(lang, amount), fee: money(lang, paid.fee ?? 0), user: `<@${userId}>`, target: `<@${target.id}>` }, 'paid') : msg(lang, 'fail')));
        return;
    }
    if (action === 'deposit' || action === 'withdraw') {
        const amount = interaction.options.getInteger('amount', true);
        await economy.getBalance(guildId, userId);
        const memberRoleIds = member.roles.cache.map((role) => role.id);
        const roleLimit = config.settings.bank.roleLimits.filter((row) => memberRoleIds.includes(row.roleId)).reduce((max, row) => Math.max(max, row.limit), config.settings.bank.limit);
        const moved = await economy.moveBank(guildId, userId, amount, action, roleLimit);
        const customBank = config.settings.messages[action];
        const bankText = moved.ok
            ? (customBank
                ? messageFor(config.settings, lang, action, { amount: money(lang, amount), wallet: money(lang, moved.wallet ?? 0), bank: money(lang, moved.bank ?? 0), fee: money(lang, moved.tax ?? 0), user: `<@${userId}>` })
                : `${msg(lang, 'bank', { wallet: money(lang, moved.wallet ?? 0), bank: money(lang, moved.bank ?? 0), fee: money(lang, moved.tax ?? 0) })} ${currency.symbol}`)
            : msg(lang, 'fail');
        await send(say(bankText));
        return;
    }
    if (action === 'leaderboard') {
        if (!config.settings.publicLeaderboard) {
            await send(say(msg(lang, 'fail')));
            return;
        }
        const rows = await economy.leaderboard(guildId);
        const lines = rows.slice(0, 10).map((row, index) => `**${index + 1}.** <@${row.user_id}> · **${money(lang, Number(row.total))}** ${currency.symbol}`);
        await send(say(lines.length ? `**${msg(lang, 'leaderboard')}**\n${lines.join('\n')}` : msg(lang, 'empty')));
        return;
    }
    if (action === 'shop') {
        const items = await economy.listShop(guildId);
        const groups = new Map();
        for (const item of items.filter((entry) => entry.enabled).slice(0, 40)) {
            const category = String(item.category || 'General');
            const group = groups.get(category) ?? [];
            group.push(item);
            groups.set(category, group);
        }
        const lines = [...groups].map(([category, group]) => `**${category}**\n${group.map((item) => `**#${item.id} · ${item.name}** — ${money(lang, Number(item.price))} ${currency.symbol}${item.description ? `\n${item.description}` : ''}`).join('\n')}`).join('\n\n').slice(0, 1850);
        await send(say(lines ? `**${msg(lang, 'shop')}**\n${lines}` : msg(lang, 'empty')));
        return;
    }
    if (action === 'buy') {
        const itemId = interaction.options.getInteger('item_id', true);
        await economy.getBalance(guildId, userId);
        const purchase = await economy.purchaseShopItem(guildId, userId, itemId, interaction.options.getString('coupon') ?? '');
        if (!purchase.ok) {
            await send(say(msg(lang, 'fail')));
            return;
        }
        const item = purchase.item;
        if (item.role_id) {
            const role = interaction.guild?.roles.cache.get(String(item.role_id));
            const botMember = await interaction.guild?.members.fetchMe().catch(() => null);
            if (!role || !botMember || role.position >= botMember.roles.highest.position) {
                await economy.adjustBalance(guildId, userId, userId, Number(item.price), `refund:shop:${item.id}`);
                await send(say(msg(lang, 'roleFail')));
                return;
            }
            try {
                await member.roles.add(role, `Server economy shop purchase #${item.id}`);
            }
            catch {
                await economy.adjustBalance(guildId, userId, userId, Number(item.price), `refund:shop:${item.id}`);
                await send(say(msg(lang, 'roleFail')));
                return;
            }
        }
        await send(say(messageFor(config.settings, lang, 'purchase', { item: String(item.name), price: money(lang, Number(item.price)), discount: money(lang, Number(purchase.discount ?? 0)), currency: `${currency.name} ${currency.symbol}` }, 'purchased')));
        return;
    }
    if (action === 'play') {
        const game = interaction.options.getString('game', true);
        const bet = interaction.options.getInteger('bet', true);
        const rules = config.settings.games[game];
        if (!rules?.enabled || bet < rules.minBet || bet > rules.maxBet) {
            await send(say(msg(lang, 'fail')));
            return;
        }
        await economy.getBalance(guildId, userId);
        const resultNumber = Math.random();
        let payout = 0;
        if ((game === 'coinflip' || game === 'cockfight') && resultNumber < (game === 'cockfight' ? .46 : .49))
            payout = bet * 2;
        else if (game === 'slots' && resultNumber < .125)
            payout = bet * 6;
        else if (game === 'slots' && resultNumber < .50)
            payout = bet * 2;
        else if (game === 'roulette' && resultNumber < .48)
            payout = bet * 2;
        else if (game === 'blackjack' && resultNumber < .42)
            payout = bet * 2;
        else if (game === 'blackjack' && resultNumber < .50)
            payout = bet;
        else if (game === 'lottery' && resultNumber < .05)
            payout = bet * 15;
        else if ((game === 'rps' || game === 'tictactoe') && resultNumber < .33)
            payout = Math.floor(bet * 2);
        else if ((game === 'rps' || game === 'tictactoe') && resultNumber < .66)
            payout = bet;
        const played = await economy.playGame(guildId, userId, game, bet, payout);
        if (!played.ok) {
            const when = played.retryAt ? msg(lang, 'cooldownWait', { minutes: Math.max(1, Math.ceil((new Date(played.retryAt).getTime() - Date.now()) / 60_000)) }) : '';
            await send(say(when ? msg(lang, 'cooldown', { when }) : msg(lang, 'fail')));
            return;
        }
        await send(say(payout > bet ? messageFor(config.settings, lang, 'gameWin', { amount: money(lang, payout - bet), currency: `${currency.name} ${currency.symbol}` }) : payout === bet ? messageFor(config.settings, lang, 'gameDraw') : messageFor(config.settings, lang, 'gameLose', { amount: money(lang, bet), currency: `${currency.name} ${currency.symbol}` })));
        return;
    }
    await send(say(msg(lang, 'fail')));
}
