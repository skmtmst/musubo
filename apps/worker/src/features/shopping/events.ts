import { getLineAccountById, recordCustomerEcDelivery } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { LineClient } from '@line-crm/line-sdk';
import type { Env } from '../../worker-env.js';
import { classifyExternalDeliveryError } from '../../services/external-delivery-retry.js';
import { customerDestinationBlocked, customerDestinationDigest } from '../../services/customer-deletion-destination.js';
import { ecNotificationRetryKey, shopOrderMessage } from '../ec-commerce/index.js';
import { MARK } from './checkout.js';
import { shoppingConfig, ShoppingError, type ShoppingConfig } from './config.js';
import { adminFor, connectionById, iso, shopConnection, stopConnection, type ShoppingConnectionRow } from './connection.js';
import { goodsTotal, isAwaiting, isPaid, readOrders, toOrderEvent, type ShopOrder } from './orders.js';

type Bindings = Env['Bindings'];
type Notice = 'confirmed' | 'paid' | 'shipped' | 'cancelled';
interface EventRow { id: string; connection_id: string; order_id: string; kind: Notice | 'fee'; detail_id: string; attempts: number; created_at: string }

const gid = (type: 'Order' | 'Fulfillment', id: unknown): string | null => (/^\d{1,20}$/.test(String(id)) ? `gid://shopify/${type}/${id}` : null);

function markOf(payload: Record<string, unknown>): { ref: string; attempt: string } | null {
  const attributes = Array.isArray(payload.note_attributes) ? payload.note_attributes as Array<{ name?: unknown; value?: unknown }> : [];
  const match = String(attributes.find((item) => item?.name === MARK)?.value ?? '').match(/^([0-9a-f]{32})\.([0-9a-f]{32})$/);
  return match ? { ref: match[1]!, attempt: match[2]! } : null;
}

const queue = (db: D1Database, connection: string, order: string, kind: EventRow['kind'], detail: string, now: number): D1PreparedStatement =>
  db.prepare(`INSERT OR IGNORE INTO shopping_events(id,connection_id,order_id,kind,detail_id,next_at,created_at)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shopping_orders WHERE connection_id=? AND order_id=?)`)
    .bind(crypto.randomUUID(), connection, order, kind, detail, iso(now), iso(now), connection, order);

/** Shopify から「お客さまの情報を消して」と来た時。musubo に残る、注文と人の結びつきを消す。 */
async function forgetOrders(db: D1Database, shop: string, ids: unknown): Promise<void> {
  const orders = JSON.stringify((Array.isArray(ids) ? ids : []).map((id) => gid('Order', id)).filter((id) => id !== null));
  const where = 'connection_id IN(SELECT id FROM shopping_connections WHERE shop_domain=?) AND order_id IN(SELECT value FROM json_each(?))';
  await db.batch(['shopping_events', 'shopping_orders'].map((table) => db.prepare(`DELETE FROM ${table} WHERE ${where}`).bind(shop, orders)));
}
/** お店がアプリを外して48時間後に来る。つなぎ直している店の物は消さない。 */
async function forgetShop(db: D1Database, shop: string): Promise<void> {
  const where = "connection_id IN(SELECT id FROM shopping_connections WHERE shop_domain=? AND status='stopped')";
  await db.batch(['shopping_events', 'shopping_orders', 'shopping_customers'].map((table) => db.prepare(`DELETE FROM ${table} WHERE ${where}`).bind(shop)));
}

/**
 * 署名を確かめた後の合図を受ける。LINE のショッピングから出た注文だけを残し、中身は残さない。
 * 目印の無い注文（お店のサイトで買った物）は、何も残さず終わる。
 */
export async function acceptShopifyEvent(db: D1Database, input: { topic: string; shop: string; payload: Record<string, unknown>; now: number }): Promise<void> {
  const { topic, payload, now } = input;
  if (topic === 'shop/redact') { await forgetShop(db, input.shop); return; }
  if (topic === 'customers/redact') { await forgetOrders(db, input.shop, payload.orders_to_redact); return; }
  const row = await shopConnection(db, input.shop);
  if (!row) return;
  if (topic === 'app/uninstalled') { await stopConnection(db, row.id, now); return; }
  if (topic === 'fulfillments/create') {
    const order = gid('Order', payload.order_id);
    const detail = gid('Fulfillment', payload.id);
    if (order && detail) await queue(db, row.id, order, 'shipped', detail, now).run();
    return;
  }
  const order = gid('Order', payload.id);
  if (!order) return;
  const mark = markOf(payload);
  if (topic === 'orders/create' && mark) {
    const customer = await db.prepare('SELECT ref FROM shopping_customers WHERE ref=? AND connection_id=?').bind(mark.ref, row.id).first();
    if (!customer) return;
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO shopping_orders(connection_id,order_id,customer_ref,order_number,attempt,awaiting_payment,created_at) VALUES(?,?,?,?,?,?,?)')
        .bind(row.id, order, mark.ref, String(payload.name ?? '').slice(0, 50), mark.attempt, ['paid', 'authorized'].includes(String(payload.financial_status)) ? 0 : 1, iso(now)),
      // 空にするのは、その支払いで出したカートだけ。後で入れた物は残す。
      db.prepare("UPDATE shopping_customers SET cart_json='[]',cart_version=cart_version+1,attempt=NULL,updated_at=? WHERE ref=? AND attempt=?").bind(iso(now), mark.ref, mark.attempt),
      queue(db, row.id, order, 'confirmed', '', now),
      ...(payload.financial_status === 'paid' ? [queue(db, row.id, order, 'fee', '', now)] : []),
    ]);
  }
  if (topic === 'orders/paid' && mark) {
    // 注文の合図より先に届くことがある。まだ注文を残していない時は、Shopify に送り直してもらう。
    const known = await db.prepare('SELECT awaiting_payment FROM shopping_orders WHERE connection_id=? AND order_id=?').bind(row.id, order).first<{ awaiting_payment: number }>();
    if (!known) {
      // 断り続けると、Shopify はお店の合図の登録ごと消す。お客さまの情報がもう無い時と、注文から1時間を過ぎた時は、受け取って終える。
      const customer = await db.prepare('SELECT 1 FROM shopping_customers WHERE ref=? AND connection_id=?').bind(mark.ref, row.id).first();
      if (customer && now - Date.parse(String(payload.created_at)) < ORDER_LAG_MS) throw new ShoppingError('order_not_ready', 409);
      return;
    }
    await db.batch([queue(db, row.id, order, 'fee', '', now), ...(known.awaiting_payment ? [queue(db, row.id, order, 'paid', '', now)] : [])]);
  }
  if (topic === 'orders/cancelled') await queue(db, row.id, order, 'cancelled', '', now).run();
}

/** お知らせだけの回数。利用料は、期限の7日まで続ける。 */
const MAX_ATTEMPTS = 8;
/** LINE の再送の印は24時間だけ効く。それを過ぎたら、二重に届くのを避けて止める。 */
const NOTICE_MS = 23 * 3_600_000;
const FEE_MS = 7 * 86_400_000;
const ORDER_LAG_MS = 3_600_000;
const wait = (attempts: number): number => Math.min(6 * 3_600_000, 60_000 * 4 ** Math.min(attempts - 1, 6));

class Skip extends Error { constructor(public code: string) { super(code); } }

/** 注文の合図の直後は、Shopify がまだ注文を返さないことがある。合図を受けた回だけ、少し待って聞き直す。待つのは、1回の実行で合わせてこの回数まで。 */
const LAG_WAITS_MS = [1_500, 4_000];
type LagWaits = number[];
async function readNewOrder(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow, event: EventRow, waits: LagWaits): Promise<ShopOrder> {
  for (let ms: number | undefined = 0; ms !== undefined; ms = waits.shift()) {
    if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
    const [order] = await readOrders(env, config, row, [event.order_id]);
    if (order) return order;
  }
  throw new ShoppingError('order_unreadable');
}

async function sendNotice(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow, event: EventRow, kind: Notice, waits: LagWaits): Promise<void> {
  const db = env.DB;
  const target = await db.prepare(`SELECT f.id,f.line_platform_user_id AS user_id,f.is_following,o.order_number,o.awaiting_payment FROM shopping_orders o
      JOIN shopping_customers u ON u.ref=o.customer_ref AND u.connection_id=o.connection_id JOIN friends f ON f.id=u.friend_id AND f.line_account_id=?
      WHERE o.connection_id=? AND o.order_id=?`).bind(row.account_id, row.id, event.order_id).first<{ id: string; user_id: string; is_following: number; order_number: string; awaiting_payment: number }>();
  if (!target) throw new Skip('friend_missing');
  if (kind === 'paid' && !target.awaiting_payment) throw new Skip('already_told');
  const order = await readNewOrder(env, config, row, event, waits);
  // ご注文の知らせを送る前に支払いが済んでいたら、「お支払いを確認」は重ねて送らない。
  if (kind === 'confirmed') await db.prepare('UPDATE shopping_orders SET awaiting_payment=? WHERE connection_id=? AND order_id=?').bind(isAwaiting(order) ? 1 : 0, row.id, event.order_id).run();
  const source = toOrderEvent(order, kind, event.detail_id);
  const retryKey = await ecNotificationRetryKey(row.account_id, source.event_id);
  const record = (attemptedSend: boolean, finish: Parameters<typeof recordCustomerEcDelivery>[1]['finish']) => recordCustomerEcDelivery(db, {
    lineAccountId: row.account_id, sourceEventType: source.event_type, sourceEventId: source.event_id, recipientId: target.id, idempotencyKey: retryKey,
    metadata: { orderNumber: target.order_number }, attemptedSend, finish,
  });
  const blocked = !target.is_following || await customerDestinationBlocked(db, await customerDestinationDigest(row.account_id, target.user_id), row.account_id, target.user_id);
  if (blocked) {
    await record(false, { kind: 'excluded', errorCode: 'friend_not_following', errorMessage: 'LINEの友だちが現在フォローしていません' });
    throw new Skip('friend_not_following');
  }
  const account = await getLineAccountById(db, row.account_id, env.LINE_CREDENTIAL_ENCRYPTION_KEY);
  if (!account?.channel_access_token) throw new ShoppingError('line_token_missing');
  const message = shopOrderMessage(source, account.line_display_name || account.name);
  if (!message) throw new Skip('no_message');
  try {
    const { requestId } = await new LineClient(account.channel_access_token).pushMessageWithRequestId(target.user_id, [message], retryKey);
    await record(true, { kind: 'accepted', providerRequestId: requestId });
  } catch (error) {
    // 同じ印の知らせを LINE がもう受けていた時は、届いた物として扱う。
    if (/LINE API error:\s*409\b/.test(error instanceof Error ? error.message : '')) { await record(false, { kind: 'accepted', providerRequestId: null }); return; }
    const failure = classifyExternalDeliveryError(error);
    await record(true, { kind: 'failed', errorCode: failure.code, errorMessage: failure.message });
    if (!failure.retryable) throw new Skip(failure.code);
    throw error;
  }
}

/** 売れた商品の代金に、承認された率をかけて Shopify の請求にのせる。注文1件に1回だけ。 */
async function chargeFee(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow, event: EventRow, waits: LagWaits): Promise<void> {
  if (!row.fee_line_id || !row.fee_percent) throw new ShoppingError('fee_not_approved');
  const order = await readNewOrder(env, config, row, event, waits);
  if (!isPaid(order)) throw new ShoppingError('order_not_paid');
  const amount = Math.floor(goodsTotal(order) * row.fee_percent / 100);
  if (amount < 1) throw new Skip('fee_zero');
  const data = await adminFor<{ appUsageRecordCreate: { appUsageRecord: { id: string } | null; userErrors: Array<{ message: string }> } }>(env, config, row,
    'mutation($line:ID!,$price:MoneyInput!,$description:String!,$key:String){appUsageRecordCreate(subscriptionLineItemId:$line,price:$price,description:$description,idempotencyKey:$key){appUsageRecord{id} userErrors{message}}}',
    { line: row.fee_line_id, price: { amount, currencyCode: 'JPY' }, description: `LINE のショッピング ${order.name}`, key: `musubo-${event.order_id}` });
  if (!data.appUsageRecordCreate.appUsageRecord) throw /exceeds balance/i.test(data.appUsageRecordCreate.userErrors[0]?.message ?? '') ? new Skip('fee_cap_reached') : new ShoppingError('fee_failed');
}

/** 順番を待つ合図を片付ける。受けた直後と、5分ごとに動く。`feesOf` は、解除する店の利用料だけを今すぐ片付ける。 */
export async function runShoppingEvents(env: Bindings, { now = Date.now(), limit = 20, feesOf = null, justReceived = false }: { now?: number; limit?: number; feesOf?: string | null; justReceived?: boolean } = {}): Promise<{ done: number; failed: number }> {
  const result = { done: 0, failed: 0 };
  const waits: LagWaits = justReceived ? [...LAG_WAITS_MS] : [];
  const config = shoppingConfig(env);
  if (!config) return result;
  const db = env.DB;
  const due = feesOf
    ? await db.prepare("SELECT * FROM shopping_events WHERE status='queued' AND kind='fee' AND connection_id=? ORDER BY created_at LIMIT 200").bind(feesOf).all<EventRow>()
    : await db.prepare("SELECT * FROM shopping_events WHERE status='queued' AND next_at<=? ORDER BY next_at,created_at LIMIT ?").bind(iso(now), limit).all<EventRow>();
  for (const event of due.results) {
    const attempts = event.attempts + 1;
    const claimed = await db.prepare("UPDATE shopping_events SET attempts=?,next_at=? WHERE id=? AND status='queued' AND attempts=?").bind(attempts, iso(now + wait(attempts)), event.id, event.attempts).run();
    if (!claimed.meta.changes) continue;
    const settle = (status: 'done' | 'skipped' | 'failed' | 'queued', code: string | null) =>
      db.prepare('UPDATE shopping_events SET status=?,error_code=? WHERE id=?').bind(status, code, event.id).run();
    try {
      const row = await connectionById(db, event.connection_id);
      if (!row) throw new Skip('disconnected');
      if (event.kind === 'fee') await chargeFee(env, config, row, event, waits);
      else await sendNotice(env, config, row, event, event.kind, waits);
      await settle('done', null);
      result.done++;
    } catch (error) {
      if (error instanceof Skip) { await settle('skipped', error.code); continue; }
      const last = (event.kind !== 'fee' && attempts >= MAX_ATTEMPTS) || now + wait(attempts) > Date.parse(event.created_at) + (event.kind === 'fee' ? FEE_MS : NOTICE_MS);
      await settle(last ? 'failed' : 'queued', error instanceof ShoppingError ? error.code : 'send_failed');
      if (last && event.kind === 'fee') logger.error('shopping_fee_uncollected', { failedCount: 1 });
      result.failed++;
    }
  }
  return result;
}
