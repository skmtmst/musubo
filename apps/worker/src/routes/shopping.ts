import { Hono, type Context } from 'hono';
import type { Env } from '../worker-env.js';
import { logger } from '@line-crm/shared/server';
import { readBoundedBytes } from '../lib/input-errors.js';
import { GapError, gapAccount, gapBody, gapWrite } from '../services/gap-common.js';
import { sha256Hex } from '../features/ai-connect/index.js';
import {
  acceptShopifyEvent, accountConnection, bindTicket, embeddedPage, embeddedPolicy, embeddedState, feeApprovalUrl, finishConnect, isShopDomain, openTicket, readShopStatus, runShoppingEvents, SHOPIFY_CALLBACK, SHOPIFY_SCOPES, shoppingConfig,
  ShoppingError, shopOfIdToken, shopToken, stateOf, stopConnection, uninstallApp, validShopifyQuery, validShopifyWebhook, WEBHOOK_PATH, type ShoppingConfig,
} from '../features/shopping/index.js';

/** お店の Shopify をつなぐ口と、Shopify からの合図の受け口。 */
export const shopping = new Hono<Env>();
shopping.onError((error, c) => {
  const known = error instanceof GapError || error instanceof ShoppingError;
  if (!known) logger.error('shopping_request_failed');
  return c.json({ success: false, error: known ? error.code : 'shopping_unavailable' }, known ? error.status : 503);
});

async function managed(c: Context<Env>, write: boolean): Promise<string> {
  const staff = c.get('staff');
  if (write) gapWrite(c, { admin: true });
  else if (!staff) throw new GapError('forbidden', 403);
  return gapAccount(c);
}
const ready = (c: Context<Env>): ShoppingConfig => {
  const config = shoppingConfig(c.env);
  if (!config) throw new ShoppingError('shopify_not_ready');
  return config;
};

shopping.get('/api/shopping/connection', async (c) => {
  const account = await managed(c, false);
  const config = shoppingConfig(c.env);
  const row = config ? await accountConnection(c.env.DB, account) : null;
  if (!config || !row) {
    return c.json({ success: true, data: { ready: config !== null, connected: false, shopName: null, adminUrl: null, unreadable: false, billingApproved: false, billingUrl: null, legalNotice: false, published: false, collectionId: null, collections: [] } });
  }
  // Shopify が読めなくても、つなぎ直しと解除はできるように、つながっていることは返す。
  const status = await readShopStatus(c.env, config, row).catch(() => null);
  if (!status) {
    return c.json({ success: true, data: { ready: true, connected: true, shopName: row.shop_name, adminUrl: `https://${row.shop_domain}/admin`, unreadable: true, billingApproved: false, billingUrl: null, legalNotice: false, published: row.published === 1, collectionId: row.collection_id, collections: [] } });
  }
  // 承認の画面を用意すると Shopify に申し込みが1つできる。承認できる人が開いた時だけ用意する。
  const staff = c.get('staff');
  const canApprove = !staff.readOnly && ['owner', 'admin'].includes(staff.role);
  return c.json({ success: true, data: {
    ready: true, connected: true, shopName: row.shop_name, adminUrl: `https://${row.shop_domain}/admin`, unreadable: false,
    billingApproved: status.feeLineId !== null, billingUrl: status.feeLineId || !canApprove ? null : await shopToken(c.env, config, row).then((token) => feeApprovalUrl(row.shop_domain, token, config)).catch(() => null),
    legalNotice: status.legalUrl !== null, published: row.published === 1, collectionId: row.collection_id, collections: status.collections,
  } });
});

shopping.post('/api/shopping/connection/install', async (c) => {
  const account = await managed(c, true);
  ready(c);
  // Shopify の中の musubo の画面から来た時は、お店がもう決まっている。
  const { shop } = await c.req.json<{ shop?: unknown }>().catch(() => ({ shop: undefined }));
  if (shop !== undefined && (typeof shop !== 'string' || !isShopDomain(shop))) throw new GapError('invalid_body');
  const ticket = await openTicket(c.env.DB, account, c.get('staff').id, Date.now());
  if (shop) await bindTicket(c.env.DB, ticket, shop, Date.now());
  return c.json({ success: true, data: { installUrl: `${new URL('/api/shopping/start', c.env.WORKER_URL).href}?ticket=${ticket}` } }, 201);
});

shopping.put('/api/shopping/connection', async (c) => {
  const account = await managed(c, true);
  const config = ready(c);
  const body = await gapBody(c);
  const collection = body.collectionId;
  if (typeof body.published !== 'boolean' || !(collection === null || (typeof collection === 'string' && /^gid:\/\/shopify\/Collection\/\d{1,20}$/.test(collection)))) throw new GapError('invalid_body');
  const row = await accountConnection(c.env.DB, account);
  if (!row) throw new ShoppingError('not_connected', 404);
  if (body.published || collection) {
    const status = await readShopStatus(c.env, config, row);
    if (body.published && !status.feeLineId) throw new ShoppingError('billing_required', 409);
    if (body.published && !status.legalUrl) throw new ShoppingError('legal_notice_required', 409);
    if (collection && !status.collections.some((item) => item.id === collection)) throw new ShoppingError('collection_missing', 409);
  }
  await c.env.DB.prepare("UPDATE shopping_connections SET published=?,collection_id=?,version=version+1,updated_at=? WHERE id=? AND status='active'").bind(body.published ? 1 : 0, collection, new Date().toISOString(), row.id).run();
  return c.json({ success: true });
});

shopping.delete('/api/shopping/connection', async (c) => {
  const account = await managed(c, true);
  const config = ready(c);
  const row = await accountConnection(c.env.DB, account);
  if (!row) throw new ShoppingError('not_connected', 404);
  // 待っている利用料は、鍵が消える前に請求にのせる。
  await runShoppingEvents(c.env, { feesOf: row.id });
  // 鍵は止めると消えるので、先に受け取っておく。受け取れなくても、musubo 側は必ず止める。
  const token = await shopToken(c.env, config, row).catch(() => null);
  await stopConnection(c.env.DB, row.id, Date.now());
  if (token) await uninstallApp(row.shop_domain, token).catch(() => logger.warn('shopping_uninstall_failed'));
  return c.json({ success: true });
});

const COOKIE = '__Host-musubo_shop';
const cookieOf = (c: Context<Env>): string | null => c.req.header('Cookie')?.match(/(?:^|;\s*)__Host-musubo_shop=(msh_[0-9a-f]{64})(?:;|$)/)?.[1] ?? null;
const setCookie = (c: Context<Env>, value: string, seconds: number): void => c.header('Set-Cookie', `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`);
const back = (c: Context<Env>, config: ShoppingConfig, result?: string): Response => c.redirect(`${config.adminUrl}/settings/connections${result ? `?shopify=${result}` : ''}`, 302);
shopping.use('/api/shopping/*', async (c, next) => { c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer'); await next(); });

async function authorizeUrl(config: ShoppingConfig, shop: string, ticket: string): Promise<string> {
  const url = new URL(`https://${shop}/admin/oauth/authorize`);
  url.search = new URLSearchParams({ client_id: config.clientId, scope: SHOPIFY_SCOPES.join(','), redirect_uri: config.callbackUrl, state: await stateOf(ticket) }).toString();
  return url.href;
}

/** 管理画面で押した人のブラウザに札を持たせて、Shopify のインストールの画面へ送る。 */
shopping.get('/api/shopping/start', async (c) => {
  const config = ready(c);
  const ticket = c.req.query('ticket') ?? '';
  const live = /^msh_[0-9a-f]{64}$/.test(ticket) ? await c.env.DB.prepare('SELECT shop_domain FROM shopping_connect_tickets WHERE ticket_hash=? AND used_at IS NULL AND expires_at>?').bind(await sha256Hex(ticket), new Date().toISOString()).first<{ shop_domain: string | null }>() : null;
  if (!live) return back(c, config, 'failed');
  setCookie(c, ticket, 1800);
  return c.redirect(live.shop_domain ? await authorizeUrl(config, live.shop_domain, ticket) : config.installUrl, 302);
});

/** Shopify がお店を決めて開く入口。管理画面の中なら musubo の画面を出す。外なら、札を持つ人は許可の画面へ、ほかの人は連携の画面へ進める。 */
shopping.get('/api/shopping/open', async (c) => {
  const config = ready(c);
  const params = new URL(c.req.url).searchParams;
  const shop = params.get('shop') ?? '';
  const ticket = cookieOf(c);
  if (!isShopDomain(shop) || !await validShopifyQuery(params, config.clientSecret)) return back(c, config, 'failed');
  if (params.get('embedded') === '1') {
    const nonce = crypto.randomUUID().replace(/-/g, '');
    c.header('Content-Security-Policy', embeddedPolicy(shop, nonce));
    return c.html(embeddedPage(config, shop, params.get('locale') ?? '', nonce));
  }
  if (!ticket || !await bindTicket(c.env.DB, ticket, shop, Date.now())) return c.redirect(`${config.adminUrl}/settings/connections?shopify_shop=${encodeURIComponent(shop)}`, 302);
  return c.redirect(await authorizeUrl(config, shop, ticket), 302);
});

/** 管理画面の中の画面が読む、このお店のつながり。 */
shopping.get('/api/shopping/embedded', async (c) => {
  const config = ready(c);
  const shop = await shopOfIdToken(c.req.header('Authorization'), config, Date.now());
  if (!shop) return c.json({ success: false, error: 'unauthorized' }, 401);
  return c.json({ success: true, data: await embeddedState(c.env.DB, shop) });
});

shopping.get(SHOPIFY_CALLBACK, async (c) => {
  const config = ready(c);
  const params = new URL(c.req.url).searchParams;
  const shop = params.get('shop') ?? '';
  const ticket = cookieOf(c);
  setCookie(c, '', 0);
  if (!ticket || !isShopDomain(shop) || params.get('state') !== await stateOf(ticket) || !await validShopifyQuery(params, config.clientSecret)) return back(c, config, 'failed');
  const code = params.get('code');
  if (!code) return back(c, config, 'denied');
  try {
    const result = await finishConnect(c.env, config, { ticket, shop, code, now: Date.now() });
    if (result.kind === 'approve') return c.redirect(result.url, 302);
    return back(c, config, result.kind === 'currency' ? 'failed' : result.kind);
  } catch {
    logger.error('shopping_connect_failed');
    return back(c, config, 'failed');
  }
});

shopping.post(WEBHOOK_PATH, async (c) => {
  const config = ready(c);
  const bytes = await readBoundedBytes(c.req.raw, 256 * 1024);
  if (!bytes) return c.json({ success: false }, 413);
  if (!await validShopifyWebhook(new Uint8Array(bytes), c.req.header('X-Shopify-Hmac-Sha256') ?? '', config.clientSecret)) return c.json({ success: false }, 401);
  const shop = c.req.header('X-Shopify-Shop-Domain') ?? '';
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch { payload = null; }
  if (!isShopDomain(shop) || !payload || typeof payload !== 'object' || Array.isArray(payload)) return c.json({ success: false }, 400);
  await acceptShopifyEvent(c.env.DB, { topic: c.req.header('X-Shopify-Topic') ?? '', shop, payload: payload as Record<string, unknown>, now: Date.now() });
  c.executionCtx.waitUntil(runShoppingEvents(c.env).catch(() => logger.error('shopping_events_failed')));
  return c.json({ success: true });
});
