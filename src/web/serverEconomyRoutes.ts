// Dashboard API for each guild's separate economy.
import { getEconomy, saveEconomy, listShop, saveShopItem, deleteShopItem, listCoupons, saveCoupon, deleteCoupon, adjustBalance, recentLedger, leaderboard } from '../db/serverEconomy';

interface Request { params: { guildId: string; action: string }; body?: Record<string, any>; query?: Record<string, unknown>; get(name: string): string | undefined }
interface Response { status(code: number): Response; set(name: string, value: string): Response; json(body: unknown): Response }
interface App { post(path: string, ...handlers: Array<(req: any, res: any, next: () => void) => unknown>): void }
interface Access { guild: { id: string }; userId: string; viaRole?: boolean; viaSupport?: boolean }
type Authorize = (req: Request, res: Response, options?: { page?: string; edit?: boolean }) => Promise<Access | null>;

export function registerServerEconomyRoutes(app: App, options: { authorize: Authorize; limiter?: (req: any, res: any, next: () => void) => void }): void {
  const middleware = options.limiter ? [options.limiter] : [];
  app.post('/api/dashboard/guild/:guildId/economy/:action', ...middleware, async (req: Request, res: Response) => {
    const action = String(req.params.action ?? '');
    const edit = action !== 'state' && action !== 'ledger' && action !== 'leaderboard';
    const access = await options.authorize(req, res, { page: 'economy', edit });
    if (!access) return;
    const guildId = access.guild.id;
    const body = req.body ?? {};
    try {
      if (action === 'state') {
        const [economy, items, coupons, top, ledger] = await Promise.all([getEconomy(guildId), listShop(guildId), listCoupons(guildId), leaderboard(guildId), recentLedger(guildId)]);
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, economy, items, coupons, top, ledger });
      }
      if (action === 'save') {
        const economy = await saveEconomy(guildId, access.userId, body);
        return res.json({ ok: true, economy });
      }
      if (action === 'item') {
        const current = await getEconomy(guildId);
        const result = await saveShopItem(guildId, body.item ?? {}, current.premium);
        return res.status(result.ok ? 200 : 400).json(result);
      }
      if (action === 'delete-item') {
        const removed = await deleteShopItem(guildId, body.id);
        return res.status(removed ? 200 : 404).json({ ok: removed, error: removed ? undefined : 'item_not_found' });
      }
      if (action === 'coupon') {
        const current = await getEconomy(guildId);
        const result = await saveCoupon(guildId, body.coupon ?? {}, current.premium);
        return res.status(result.ok ? 200 : 400).json(result);
      }
      if (action === 'delete-coupon') {
        const removed = await deleteCoupon(guildId, body.id);
        return res.status(removed ? 200 : 404).json({ ok: removed, error: removed ? undefined : 'coupon_not_found' });
      }
      if (action === 'adjust') {
        const target = String(body.user_id ?? '');
        if (!/^\d{15,25}$/.test(target)) return res.status(400).json({ ok: false, error: 'invalid_user' });
        const result = await adjustBalance(guildId, target, access.userId, body.delta, body.reason);
        return res.status(result.ok ? 200 : 400).json(result);
      }
      if (action === 'ledger') {
        const target = typeof body.user_id === 'string' && /^\d{15,25}$/.test(body.user_id) ? body.user_id : undefined;
        return res.json({ ok: true, rows: await recentLedger(guildId, target) });
      }
      if (action === 'leaderboard') return res.json({ ok: true, rows: await leaderboard(guildId) });
      return res.status(404).json({ ok: false, error: 'unknown_action' });
    } catch (error) {
      if (error instanceof Error && error.message === 'economy_capacity_limit') return res.status(400).json({ ok: false, error: 'economy_capacity_limit' });
      require('../utils/logger').error(`Server economy API ${action} failed for guild ${guildId}:`, error);
      return res.status(500).json({ ok: false, error: 'economy_failed' });
    }
  });
}
