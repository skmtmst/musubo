import type { Env } from '../../worker-env.js';
import type { EcEvent } from '../ec-commerce/index.js';
import type { ShoppingConfig } from './config.js';
import { adminFor, type ShoppingConnectionRow } from './connection.js';

export type OrderState = 'awaiting_payment' | 'preparing' | 'partly_shipped' | 'shipped' | 'cancelled' | 'refunded';
export interface PastOrder { id: string; number: string; date: string; state: OrderState; items: Array<{ name: string; quantity: number; image: string | null }>; total: number; statusUrl: string; trackingUrl: string | null }

interface Tracking { company: string | null; number: string | null; url: string | null }
export interface ShopOrder {
  id: string; name: string; createdAt: string; cancelledAt: string | null; displayFinancialStatus: string | null; displayFulfillmentStatus: string; statusPageUrl: string | null;
  currentTotalPriceSet: { shopMoney: { amount: string } }; currentSubtotalPriceSet: { shopMoney: { amount: string } };
  totalShippingPriceSet: { shopMoney: { amount: string } }; shippingLine: { title: string } | null;
  lineItems: { nodes: Array<{ name: string; quantity: number; image: { url: string } | null; discountedTotalSet: { shopMoney: { amount: string } } }> };
  fulfillments: Array<{ id: string; trackingInfo: Tracking[] }>;
}
const ORDER = 'id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus statusPageUrl currentTotalPriceSet{shopMoney{amount}} currentSubtotalPriceSet{shopMoney{amount}} totalShippingPriceSet{shopMoney{amount}} shippingLine{title} lineItems(first:20){nodes{name quantity image{url(transform:{maxWidth:200})} discountedTotalSet{shopMoney{amount}}}} fulfillments(first:20){id trackingInfo(first:1){company number url}}';
const yen = (value: { shopMoney: { amount: string } }): number => Math.round(Number(value.shopMoney.amount));
const PAID = ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'];
/** お店が売上を確定し、代金を受け取ったか。利用料はこの後に請求する。 */
export const isPaid = (order: ShopOrder): boolean => PAID.includes(order.displayFinancialStatus ?? '');
/** お客さまがまだ払っていないか。カードの枠を押さえた（売上の確定待ち）注文は、お客さまの支払いは済んでいる。 */
export const isAwaiting = (order: ShopOrder): boolean => !isPaid(order) && order.displayFinancialStatus !== 'AUTHORIZED';
export const goodsTotal = (order: ShopOrder): number => yen(order.currentSubtotalPriceSet);

export async function readOrders(env: Env['Bindings'], config: ShoppingConfig, row: ShoppingConnectionRow, ids: string[]): Promise<ShopOrder[]> {
  if (!ids.length) return [];
  const data = await adminFor<{ nodes: Array<ShopOrder | null> }>(env, config, row, `query($ids:[ID!]!){nodes(ids:$ids){...on Order{${ORDER}}}}`, { ids });
  return data.nodes.filter((order): order is ShopOrder => Boolean(order?.id));
}

const CARRIERS: Record<string, string> = { yamato: 'ヤマト運輸', sagawa: '佐川急便', 'japan post': '日本郵便', seino: '西濃運輸', fukuyama: '福山通運', ecohai: 'エコ配' };
/** Shopify は「Yamato (JA)」のように返す。知らない会社は、そのままの名前を出す。 */
export function carrierName(company: string | null): string | null {
  const name = company?.trim();
  if (!name) return null;
  const key = Object.keys(CARRIERS).find((word) => name.toLowerCase().startsWith(word));
  return key ? CARRIERS[key]! : name;
}
const httpsUrl = (value: string | null | undefined): string | null => (value && /^https:\/\//.test(value) ? value : null);

export function orderState(order: ShopOrder): OrderState {
  if (order.displayFinancialStatus === 'REFUNDED') return 'refunded';
  if (order.cancelledAt) return 'cancelled';
  if (order.displayFulfillmentStatus === 'FULFILLED') return 'shipped';
  if (order.displayFulfillmentStatus === 'PARTIALLY_FULFILLED') return 'partly_shipped';
  return isAwaiting(order) ? 'awaiting_payment' : 'preparing';
}

export function toPastOrder(order: ShopOrder): PastOrder {
  const state = orderState(order);
  const day = new Date(Date.parse(order.createdAt) + 9 * 3_600_000);
  return {
    id: order.id, number: order.name, date: `${day.getUTCMonth() + 1}/${day.getUTCDate()}`, state, total: yen(order.currentTotalPriceSet),
    items: order.lineItems.nodes.map((item) => ({ name: item.name, quantity: item.quantity, image: item.image?.url ?? null })),
    statusUrl: httpsUrl(order.statusPageUrl) ?? '',
    trackingUrl: state === 'shipped' ? httpsUrl(order.fulfillments.flatMap((item) => item.trackingInfo).find((info) => info.url)?.url) : null,
  };
}

export interface PlacedOrder { number: string; waiting: boolean; lines: Array<{ name: string; quantity: number; amount: number }>; subtotal: number; shipping: number; shippingName: string; total: number }
/** 支払いから戻った画面に出す、受け付けた注文。 */
export const toPlacedOrder = (order: ShopOrder): PlacedOrder => ({
  number: order.name, waiting: isAwaiting(order), subtotal: goodsTotal(order), shipping: yen(order.totalShippingPriceSet), shippingName: order.shippingLine?.title ?? '', total: yen(order.currentTotalPriceSet),
  lines: order.lineItems.nodes.map((item) => ({ name: item.name, quantity: item.quantity, amount: yen(item.discountedTotalSet) })),
});

/** トークへ送るカードの元。発送は、その1回分の番号だけを見る。 */
export function toOrderEvent(order: ShopOrder, kind: 'confirmed' | 'paid' | 'shipped' | 'cancelled', fulfillmentId: string): EcEvent {
  const tracking = kind === 'shipped' ? order.fulfillments.find((item) => item.id === fulfillmentId)?.trackingInfo[0] : undefined;
  return {
    event_id: `shopify:${order.id}:${kind}:${fulfillmentId}`, occurred_at: order.createdAt,
    event_type: { confirmed: 'ec.order.confirmed', paid: 'ec.order.payment_received', shipped: 'ec.order.shipped', cancelled: 'ec.order.cancelled' }[kind],
    order: { number: order.name, total: yen(order.currentTotalPriceSet), detail_url: httpsUrl(order.statusPageUrl), awaiting_payment: isAwaiting(order), items: order.lineItems.nodes.map((item) => ({ name: item.name, quantity: item.quantity })) },
    shipping: { carrier: carrierName(tracking?.company ?? null), tracking_number: tracking?.number ?? null, tracking_url: httpsUrl(tracking?.url) },
  };
}
