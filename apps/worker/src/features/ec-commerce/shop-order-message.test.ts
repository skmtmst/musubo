import { describe, expect, it } from 'vitest';
import type { EcEvent } from './member-snapshot.js';
import { shopOrderMessage } from './shop-order-message.js';

const make = (event_type: string, order: object = {}, rest: object = {}) => {
  const event = {
    event_id: 'e1', event_type, occurred_at: '2026-01-01T00:00:00Z',
    order: { number: '#1001', total: 1706, detail_url: 'https://shop.example/orders/1', items: [{ name: '見本の商品', quantity: 2 }], ...order }, ...rest,
  } as unknown as EcEvent;
  return JSON.stringify(shopOrderMessage(event, '見本の店'));
};

describe('Shopify の注文の決まった文', () => {
  it('ご注文は、番号・商品・合計と注文のページを出す', () => {
    const card = make('ec.order.confirmed');
    for (const word of ['見本の店', 'ご注文ありがとうございます', '#1001', '見本の商品 × 2', '1,706円', '注文のページを見る', 'https://shop.example/orders/1']) expect(card).toContain(word);
    expect(card).not.toContain('お支払い待ち');
  });

  it('支払いがまだなら、お支払い待ちの案内に変わる', () => {
    const card = make('ec.order.confirmed', { awaiting_payment: true });
    for (const word of ['ご注文を受け付けました', 'お支払い待ち', 'お店からのメールをご確認ください']) expect(card).toContain(word);
    expect(card).not.toContain('ご注文ありがとうございます');
  });

  it('お支払いの確認は、番号と合計だけを出す', () => {
    const card = make('ec.order.payment_received');
    expect(card).toContain('お支払いを確認しました');
    expect(card).toContain('1,706円');
    expect(card).not.toContain('見本の商品');
  });

  it('発送は、番号がある時だけ配送状況を開き、商品名は出さない', () => {
    const withNumber = make('ec.order.shipped', {}, { shipping: { carrier: 'ヤマト運輸', tracking_number: '0000', tracking_url: 'https://track.example/0000' } });
    for (const word of ['ヤマト運輸', '0000', '配送状況を見る', 'https://track.example/0000']) expect(withNumber).toContain(word);
    expect(withNumber).not.toContain('見本の商品');
    const without = make('ec.order.shipped');
    expect(without).toContain('注文のページを見る');
    expect(without).not.toContain('送り状番号');
  });

  it('キャンセルは番号だけ。決まった文が無い出来事は送らない', () => {
    expect(make('ec.order.cancelled')).toContain('ご注文をキャンセルしました');
    expect(make('ec.order.cancelled')).not.toContain('1,706円');
    expect(make('ec.order.refunded')).toBe('null');
    expect(make('ec.subscription.upcoming')).toBe('null');
  });
});
