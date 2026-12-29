import { orderCardBadge, orderCardBubble } from '@line-crm/shared';
import type { Message } from '@line-crm/line-sdk';
import type { EcEvent } from './member-snapshot.js';

/**
 * Shopify の注文の知らせ。どの店でも同じ決まった文を送る（お店が編集する画面は無い）。
 * 店の名前や業種に寄った言葉は入れない。合図で中身が分かる物だけを出す。
 */
type Fixed = { title: string; rows: (event: EcEvent) => Array<[string, string]> };

const yen = (value: number): string => `${value.toLocaleString('ja-JP')}円`;
const total = (event: EcEvent): Array<[string, string]> =>
  typeof event.order?.total === 'number' ? [['合計', yen(event.order.total)]] : [];

function items(event: EcEvent): Array<[string, string]> {
  const all = event.order?.items ?? [];
  const shown = all.slice(0, 3).map((item) => `${item.name} × ${item.quantity}`);
  if (all.length > shown.length) shown.push(`ほか${all.length - shown.length}点`);
  return shown.length ? [['商品', shown.join('\n')]] : [];
}

const MESSAGES: Record<string, Fixed> = {
  'ec.order.confirmed': { title: 'ご注文ありがとうございます', rows: (event) => [...items(event), ...total(event)] },
  'ec.order.payment_received': { title: 'お支払いを確認しました', rows: total },
  // 商品名は出さない。分けて送った時に、まだ送っていない物まで送ったように見えるため。
  'ec.order.shipped': {
    title: '商品を発送しました',
    rows: (event) => [
      ...(event.shipping?.carrier ? [['配送会社', event.shipping.carrier] as [string, string]] : []),
      ...(event.shipping?.tracking_number ? [['送り状番号', event.shipping.tracking_number] as [string, string]] : []),
    ],
  },
  'ec.order.cancelled': { title: 'ご注文をキャンセルしました', rows: () => [] },
};

const AWAITING_TITLE = 'ご注文を受け付けました';
const AWAITING_NOTE = 'お支払いの方法は、ご注文の時の画面か、お店からのメールをご確認ください。';

/** 決まった文が無い出来事は null。呼ぶ側は何も送らない。 */
export function shopOrderMessage(event: EcEvent, shopName: string): Message | null {
  const fixed = MESSAGES[event.event_type];
  if (!fixed) return null;
  const awaiting = event.event_type === 'ec.order.confirmed' && event.order?.awaiting_payment === true;
  const title = awaiting ? AWAITING_TITLE : fixed.title;
  const tracking = event.event_type === 'ec.order.shipped' ? event.shipping?.tracking_url : null;
  const page = event.order?.detail_url;
  const contents = orderCardBubble({
    shopName,
    title,
    badge: orderCardBadge(event.event_type, awaiting),
    rows: [...(event.order?.number ? [['注文番号', event.order.number] as [string, string]] : []), ...fixed.rows(event)],
    note: awaiting ? AWAITING_NOTE : null,
    button: tracking ? { label: '配送状況を見る', url: tracking } : page ? { label: '注文のページを見る', url: page } : null,
  });
  return { type: 'flex', altText: title, contents } as Message;
}
