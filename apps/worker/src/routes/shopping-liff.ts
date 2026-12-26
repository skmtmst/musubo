import { Hono, type Context } from 'hono';
import type { Env } from '../worker-env.js';
import { logger } from '@line-crm/shared/server';
import {
  accountConnection, cartOf, keepDelivery, MAX_QUANTITY, openCheckout, openCustomer, quoteOrder, readCartLines, readCatalog, readDelivery, readOrders, readShopStatus, savedDelivery, setCartItem,
  shoppingConfig, ShoppingError, toPastOrder, toPlacedOrder, type ShoppingConfig, type ShoppingConnectionRow, type ShoppingCustomer,
} from '../features/shopping/index.js';
import { resolveAccountIdFromLiff, verifyCallerLineUserId } from './booking/identity.js';
import { shoppingAllowed } from './shopping.js';

/** LINE の中のショッピング。どの口も、LINE の本人・LINE アカウント・お店の3つで照らし合わせる。 */
export const shoppingLiff = new Hono<Env>();
shoppingLiff.onError((error, c) => {
  const known = error instanceof ShoppingError;
  if (!known) logger.error('shopping_liff_failed');
  return c.json({ success: false, error: known ? error.code : 'shopping_unavailable' }, known ? error.status : 503);
});
shoppingLiff.use('/api/liff/shopping/*', async (c, next) => { c.header('Cache-Control', 'private, no-store'); await next(); });

interface Shopper { config: ShoppingConfig; row: ShoppingConnectionRow; customer: ShoppingCustomer }
/** closed は「ただいま準備中です」の印。公開を止めている間も、注文履歴だけは見られる。 */
async function shopper(c: Context<Env>, options: { evenClosed?: boolean } = {}): Promise<Shopper> {
  const account = await resolveAccountIdFromLiff(c);
  const lineUserId = account ? await verifyCallerLineUserId(c, account) : null;
  if (!account || !lineUserId) throw new ShoppingError('unauthorized', 401);
  const config = shoppingConfig(c.env);
  const row = config ? await accountConnection(c.env.DB, account) : null;
  if (!config || !row || !await shoppingAllowed(c.env.DB, account) || (!row.published && !options.evenClosed)) throw new ShoppingError('closed', 404);
  const friend = await c.env.DB.prepare('SELECT id FROM friends WHERE line_account_id=? AND line_platform_user_id=?').bind(account, lineUserId).first<{ id: string }>();
  if (!friend) throw new ShoppingError('friend_required', 403);
  return { config, row, customer: await openCustomer(c.env.DB, row.id, friend.id, Date.now()) };
}
async function input(c: Context<Env>): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null) as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ShoppingError('invalid_body', 400);
  return body as Record<string, unknown>;
}

shoppingLiff.get('/api/liff/shopping/catalog', async (c) => {
  const { config, row } = await shopper(c);
  const collection = c.req.query('collection') || null;
  const after = c.req.query('after') || null;
  if ((collection && !/^gid:\/\/shopify\/Collection\/\d{1,20}$/.test(collection)) || (after && after.length > 500)) throw new ShoppingError('invalid_query', 400);
  return c.json({ success: true, data: { storeName: row.shop_name, taxesIncluded: row.taxes_included === 1, ...await readCatalog(c.env, config, row, { collection, after }) } });
});

shoppingLiff.get('/api/liff/shopping/cart', async (c) => {
  const { config, row, customer } = await shopper(c);
  const items = cartOf(customer);
  const [lines, delivery] = await Promise.all([readCartLines(c.env, config, row, items), savedDelivery(c.env, customer)]);
  // お店が消した商品は、カートからも外す。残すと、いつまでも支払いへ進めない。
  const gone = items.find((item) => !lines.some((line) => line.variant.id === item.v));
  if (gone) await setCartItem(c.env.DB, customer, gone.v, 0, false, Date.now()).catch(() => undefined);
  return c.json({ success: true, data: { lines, delivery } });
});

shoppingLiff.post('/api/liff/shopping/cart', async (c) => {
  const { config, row, customer } = await shopper(c);
  const body = await input(c);
  const quantity = body.quantity;
  if (typeof body.variantId !== 'string' || !/^gid:\/\/shopify\/ProductVariant\/\d{1,20}$/.test(body.variantId) || !Number.isInteger(quantity) || (quantity as number) < 0 || (quantity as number) > MAX_QUANTITY) throw new ShoppingError('invalid_body', 400);
  const items = await setCartItem(c.env.DB, customer, body.variantId, quantity as number, body.add === true, Date.now());
  return c.json({ success: true, data: { lines: await readCartLines(c.env, config, row, items) } });
});

shoppingLiff.post('/api/liff/shopping/quote', async (c) => {
  const { config, row, customer } = await shopper(c);
  const body = await input(c);
  const delivery = readDelivery(body.delivery);
  const [{ quote }, status] = await Promise.all([quoteOrder(c.env, config, row, customer, delivery, '0'.repeat(32)), readShopStatus(c.env, config, row)]);
  if (typeof body.remember === 'boolean') await keepDelivery(c.env, customer.ref, body.remember ? delivery : null, Date.now());
  return c.json({ success: true, data: { ...quote, legalUrl: status.legalUrl } });
});

shoppingLiff.post('/api/liff/shopping/checkout', async (c) => {
  const { config, row, customer } = await shopper(c);
  const body = await input(c);
  if (!Number.isInteger(body.total)) throw new ShoppingError('invalid_body', 400);
  return c.json({ success: true, data: await openCheckout(c.env, config, row, customer, readDelivery(body.delivery), body.total as number, Date.now()) });
});

/** 支払いの画面から戻った時に、注文が届いたかを見る。届くまでは null。 */
shoppingLiff.get('/api/liff/shopping/result', async (c) => {
  const { config, row, customer } = await shopper(c, { evenClosed: true });
  const attempt = c.req.query('attempt') ?? '';
  const known = await c.env.DB.prepare('SELECT order_id FROM shopping_orders WHERE connection_id=? AND customer_ref=? AND attempt=?').bind(row.id, customer.ref, attempt).first<{ order_id: string }>();
  const [order] = known ? await readOrders(c.env, config, row, [known.order_id]) : [];
  return c.json({ success: true, data: order ? toPlacedOrder(order) : null });
});

shoppingLiff.get('/api/liff/shopping/orders', async (c) => {
  const { config, row, customer } = await shopper(c, { evenClosed: true });
  const rows = await c.env.DB.prepare('SELECT order_id FROM shopping_orders WHERE connection_id=? AND customer_ref=? ORDER BY created_at DESC,order_id DESC LIMIT 50').bind(row.id, customer.ref).all<{ order_id: string }>();
  const orders = await readOrders(c.env, config, row, rows.results.map((item) => item.order_id));
  return c.json({ success: true, data: { storeName: row.shop_name, orders: orders.map(toPastOrder) } });
});
