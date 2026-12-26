import { orderCardBadge, orderCardBubble } from '@line-crm/shared';
import type { Message } from '@line-crm/line-sdk';
import type { EcEvent } from './member-snapshot.js';

export type EcNotificationCopy = {
  title?: string | null;
  introText?: string | null;
  outroText?: string | null;
  buttonLabel?: string | null;
  buttonUrl?: string | null;
  imageUrl?: string | null;
  /** カードの上に出すお店の名前。 */
  shopName?: string | null;
  test?: boolean;
};

const yen = (value: number): string => `${value.toLocaleString('ja-JP')}円`;



function itemText(event: EcEvent): string {
  const items = event.order?.items ?? event.subscription?.items ?? [];
  const visible = items.slice(0, 3).map((item) => `${item.name} × ${item.quantity}`);
  if (items.length > visible.length) visible.push(`ほか${items.length - visible.length}点`);
  return visible.join('\n');
}

/** 注文は入ったが、お支払いがまだの注文。口座は musubo に持たないので、カードには書かない。 */
function isAwaitingPayment(event: EcEvent): boolean {
  return event.event_type === 'ec.order.bank_transfer_reminder'
    || (event.event_type === 'ec.order.confirmed'
      && (event.order?.awaiting_payment ?? /銀行|振込/.test(event.order?.payment_method || '')));
}

function details(event: EcEvent): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (event.order?.number) rows.push(['注文番号', event.order.number]);

  if (event.event_type === 'ec.order.confirmed') {
    const items = itemText(event);
    if (items) rows.push(['商品', items]);
    if (typeof event.order?.total === 'number') rows.push(['合計', yen(event.order.total)]);
    if (event.order?.delivery_date) rows.push(['お届け予定', `${event.order.delivery_date}${event.order.delivery_time ? ` ${event.order.delivery_time}` : ''}`]);
  }
  if (event.event_type === 'ec.order.payment_received' && typeof event.order?.total === 'number') {
    rows.push(['入金額', yen(event.order.total)]);
  }
  if (event.event_type === 'ec.order.bank_transfer_reminder' && event.order?.payment_deadline) {
    rows.push(['お支払い期限', event.order.payment_deadline]);
  }
  if (event.event_type === 'ec.order.shipped') {
    const items = itemText(event);
    if (items) rows.push(['商品', items]);
    if (event.shipping?.carrier) rows.push(['配送会社', event.shipping.carrier]);
    if (event.shipping?.tracking_number) rows.push(['送り状番号', event.shipping.tracking_number]);
  }
  if (event.event_type === 'ec.order.refunded' && event.refund?.amount != null) {
    rows.push(['返金額', yen(event.refund.amount)]);
  }
  if (event.event_type.startsWith('ec.subscription.')) {
    if (event.subscription?.contract_number) rows.push(['定期便番号', event.subscription.contract_number]);
    if (event.subscription?.next_order_date) rows.push(['次回確定日', event.subscription.next_order_date]);
    if (event.subscription?.change_deadline) rows.push(['変更期限', event.subscription.change_deadline]);
    const items = itemText(event);
    if (items) rows.push(['商品', items]);
    if (event.subscription?.scheduled_shipping_date) rows.push(['発送予定日', event.subscription.scheduled_shipping_date]);
    if (event.subscription?.amount != null) rows.push(['お支払い金額', yen(event.subscription.amount)]);
    if (event.subscription?.retry_status) rows.push(['再決済結果', event.subscription.retry_status]);
  }
  return rows;
}

function defaultTitle(eventType: string): string {
  return ({
    'ec.order.confirmed': 'ご注文ありがとうございます',
    'ec.order.payment_received': 'ご入金を確認いたしました',
    'ec.order.bank_transfer_reminder': '銀行振込期限のご案内',
    'ec.order.shipped': '商品を発送しました',
    'ec.order.cancelled': 'ご注文のキャンセルを承りました',
    'ec.order.refunded': '返金手続きが完了しました',
    'ec.subscription.upcoming': '次回の定期便をお知らせします',
    'ec.subscription.payment_failed': '定期便のお支払いをご確認ください',
    'ec.subscription.card_updated': 'カード変更・再決済結果のご案内',
    'ec.subscription.cancelled': '定期便の解約を受け付けました',
    // 知らない種類のときの見出し。どの契約先でも使うので店名は書かない。
  } as Record<string, string>)[eventType] || 'ショップからのお知らせ';
}

function destination(event: EcEvent, copy: EcNotificationCopy): string {
  return copy.buttonUrl
    || event.shipping?.tracking_url
    || event.subscription?.payment_method_update_url
    || event.subscription?.mypage_subscription_url
    || event.subscription?.manage_url
    || event.order?.detail_url
    || '';
}

const AWAITING_NOTE = 'お支払いの方法は、ご注文の時の画面か、お店からのメールをご確認ください。';

export function ecFlexMessage(event: EcEvent, copy: EcNotificationCopy = {}): Message {
  const title = (copy.title || defaultTitle(event.event_type)).trim();
  const awaiting = isAwaitingPayment(event);
  // 支払いの案内では、設定のボタンより、この注文のページを先に使う。ほかの注文・ほかの店へ案内しないため。
  const url = awaiting ? event.order?.detail_url || '' : destination(event, copy);
  const label = awaiting ? '注文のページを見る' : copy.buttonLabel?.trim() ?? '';
  const contents = orderCardBubble({
    shopName: copy.shopName, title, introText: copy.introText, outroText: copy.outroText, imageUrl: copy.imageUrl, test: copy.test,
    badge: orderCardBadge(event.event_type, awaiting),
    rows: details(event),
    note: awaiting ? AWAITING_NOTE : null,
    button: url && label ? { label, url } : null,
  });
  return { type: 'flex', altText: `${copy.test ? '【テスト】' : ''}${title}`.slice(0, 400), contents } as Message;
}
