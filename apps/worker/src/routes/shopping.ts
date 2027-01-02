import { Hono, type Context } from 'hono';
import type { Env } from '../worker-env.js';
import { logger } from '@line-crm/shared/server';
import { readBoundedBytes } from '../lib/input-errors.js';
import { GapError, gapAccount, gapBody, gapWrite } from '../services/gap-common.js';
import { sha256Hex } from '../features/ai-connect/index.js';
import {
  acceptShopifyEvent, accountConnection, bindTicket, embeddedError, embeddedPage, embeddedPolicy, embeddedState, feeApprovalUrl, finishConnect, isShopDomain, openTicket, readShopStatus, runShoppingEvents, saveShopping, shopConnection, SHOPIFY_CALLBACK, SHOPIFY_SCOPES, shoppingConfig,
  ShoppingError, shopOfIdToken, shopOfProof, shopToken, stateOf, stopConnection, uninstallApp, validShopifyQuery, validShopifyWebhook, WEBHOOK_PATH, type ShoppingConfig,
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
  const config = ready(c);
  const { link } = await c.req.json<{ link?: unknown }>().catch(() => ({ link: undefined }));
  // お店が決まるのは、Shopify の中の musubo の画面だけ。証明が無ければ、アプリを入れる画面を開く。
  if (link === undefined) return c.json({ success: true, data: { installUrl: config.installUrl } }, 201);
  const shop = typeof link === 'string' ? await shopOfProof(link, config.clientSecret, Date.now()) : null;
  if (!shop) throw new ShoppingError('link_expired', 410);
  const ticket = await openTicket(c.env.DB, account, c.get('staff').id, Date.now());
  await bindTicket(c.env.DB, ticket, shop, Date.now());
  return c.json({ success: true, data: { installUrl: `${new URL('/api/shopping/start', c.env.WORKER_URL).href}?ticket=${ticket}` } }, 201);
});

shopping.put('/api/shopping/connection', async (c) => {
  const account = await managed(c, true);
  const config = ready(c);
  const body = await gapBody(c);
  const row = await accountConnection(c.env.DB, account);
  if (!row) throw new ShoppingError('not_connected', 404);
  await saveShopping(c.env, config, row, body);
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

/** 管理画面で押した人のブラウザに札を持たせて、その人が証明したお店の、許可の画面へ送る。 */
shopping.get('/api/shopping/start', async (c) => {
  const config = ready(c);
  const ticket = c.req.query('ticket') ?? '';
  const live = /^msh_[0-9a-f]{64}$/.test(ticket) ? await c.env.DB.prepare('SELECT shop_domain FROM shopping_connect_tickets WHERE ticket_hash=? AND used_at IS NULL AND expires_at>?').bind(await sha256Hex(ticket), new Date().toISOString()).first<{ shop_domain: string | null }>() : null;
  if (!live?.shop_domain) return back(c, config, 'failed');
  setCookie(c, ticket, 1800);
  return c.redirect(await authorizeUrl(config, live.shop_domain, ticket), 302);
});

/** Shopify の管理画面から開く入口。中に musubo の画面を出す。 */
shopping.get('/api/shopping/open', async (c) => {
  const config = shoppingConfig(c.env);
  const params = new URL(c.req.url).searchParams;
  const shop = params.get('shop') ?? '';
  const nonce = crypto.randomUUID().replace(/-/g, '');
  if (!config || !isShopDomain(shop) || !await validShopifyQuery(params, config.clientSecret)) {
    c.header('Content-Security-Policy', embeddedPolicy(null, nonce));
    return c.html(embeddedError(), config ? 401 : 503);
  }
  if (params.get('embedded') !== '1') return back(c, config);
  c.header('Content-Security-Policy', embeddedPolicy(shop, nonce));
  return c.html(embeddedPage(config, shop, params.get('locale') ?? '', nonce));
});

/** 管理画面の中の画面から来た人の、お店。開いている人の印が無ければ断る。 */
async function insideShop(c: Context<Env>, config: ShoppingConfig): Promise<string> {
  const shop = await shopOfIdToken(c.req.header('Authorization'), config, Date.now());
  if (!shop) throw new ShoppingError('unauthorized', 401);
  return shop;
}
async function insideConnection(c: Context<Env>, config: ShoppingConfig) {
  const row = await shopConnection(c.env.DB, await insideShop(c, config));
  if (!row) throw new ShoppingError('not_connected', 404);
  return row;
}
shopping.get('/api/shopping/embedded', async (c) => {
  const config = ready(c);
  return c.json({ success: true, data: await embeddedState(c.env, config, await insideShop(c, config), Date.now()) });
});
shopping.put('/api/shopping/embedded', async (c) => {
  const config = ready(c);
  const row = await insideConnection(c, config);
  await saveShopping(c.env, config, row, await c.req.json<Record<string, unknown>>().catch(() => ({})));
  return c.json({ success: true, data: await embeddedState(c.env, config, row.shop_domain, Date.now()) });
});
/** 利用料の承認の画面を用意する。承認が終わると、Shopify の中の musubo に戻る。 */
shopping.post('/api/shopping/embedded/approval', async (c) => {
  const config = ready(c);
  const row = await insideConnection(c, config);
  const url = await feeApprovalUrl(row.shop_domain, await shopToken(c.env, config, row), config, `https://${row.shop_domain}/admin/apps/${config.clientId}`);
  return c.json({ success: true, data: { url } });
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
    return back(c, config, result.kind);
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
  c.executionCtx.waitUntil(runShoppingEvents(c.env, { justReceived: true }).catch(() => logger.error('shopping_events_failed')));
  return c.json({ success: true });
});
