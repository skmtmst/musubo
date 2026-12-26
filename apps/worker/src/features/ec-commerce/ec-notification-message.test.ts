import { describe, expect, it } from 'vitest';
import { ecFlexMessage } from './ec-notification-message.js';

describe('EC LINE通知カード', () => {
  it.each([null, ''])('保存済みの見出しが未設定でも既定の見出しで送信用カードを作る: %j', title => {
    const event = {
      event_id: 'order-default-title', event_type: 'ec.order.confirmed' as const,
      occurred_at: '2026-10-29T00:00:00Z', line_user_id: 'U00000000000000000000000000000000',
    };
    const message = ecFlexMessage(event, { title, introText: '', outroText: '' });
    expect(message).toEqual(ecFlexMessage(event));
    expect(message.type).toBe('flex');
  });

  const bankOrder = {
    event_id: 'test-order-bank-1', event_type: 'ec.order.confirmed' as const,
    occurred_at: '2026-08-20T12:00:00+09:00',
    line_user_id: 'U00000000000000000000000000000000',
    order: { number: 'NEN-001', total: 2430, payment_method: '銀行振込', items: [{ name: '鹿肉ミンチ', quantity: 1 }], detail_url: 'https://shop.example/orders/1' },
  };

  it('お支払い待ちの注文には、口座を書かず、この注文のページへ案内する。設定のボタンの行き先は使わない', () => {
    const json = JSON.stringify(ecFlexMessage(bankOrder, { title: 'ご注文ありがとうございます', buttonLabel: '注文内容を確認する', buttonUrl: 'https://other-shop.example/mypage' }));
    expect(json).toContain('お支払い待ち');
    expect(json).toContain('"label":"注文のページを見る","uri":"https://shop.example/orders/1"');
    expect(json).not.toContain('other-shop.example');
    expect(json).not.toMatch(/金融機関|支店|名義|(普通|当座) ?\d/);
  });

  it('注文のページが無い時は、押せないボタンも、ほかの行き先も出さない', () => {
    const message = ecFlexMessage({ ...bankOrder, order: { ...bankOrder.order, detail_url: null } }, { buttonLabel: '見る', buttonUrl: 'https://other-shop.example/mypage' });
    expect(JSON.stringify(message)).toContain('お店からのメールをご確認ください');
    expect((message as { contents: { footer?: unknown } }).contents.footer).toBeUndefined();
  });

  it.each([[true, 'コンビニ決済', 'お支払い待ち'], [false, '銀行振込', 'ご注文']])('支払いの状態が分かる時は、支払い方法の名前より先に使う: %s %s', (awaiting, method, badge) => {
    const json = JSON.stringify(ecFlexMessage({ ...bankOrder, order: { ...bankOrder.order, payment_method: method, awaiting_payment: awaiting } }));
    expect(json).toContain(`"text":"${badge}"`);
  });

  it('LINE Flex に無い項目（letterSpacing）を含めない。検証の Outbox 再送で 2 件が拒否された（2026-09-17）', () => {
    const message = ecFlexMessage({
      event_id: 'test-flex-fields-1', event_type: 'ec.order.confirmed',
      occurred_at: '2026-08-20T12:00:00+09:00',
      line_user_id: 'U00000000000000000000000000000000',
      order: { number: 'NEN-009', total: 2430, payment_method: 'クレジットカード' },
    }, { title: 'ご注文ありがとうございます', introText: 'いつもありがとうございます', test: true });
    const json = JSON.stringify(message);
    expect(json).not.toContain('letterSpacing');
    expect(json).not.toContain('"text":"musubo"');
    expect(json).not.toContain('"text":"然"');
  });

  it('銀行振込以外の注文には、お支払い待ちの案内を付けない', () => {
    const message = ecFlexMessage({
      event_id: 'test-order-card-1', event_type: 'ec.order.confirmed',
      occurred_at: '2026-08-20T12:00:00+09:00',
      line_user_id: 'U00000000000000000000000000000000',
      order: { number: 'NEN-002', total: 2430, payment_method: 'クレジットカード' },
    });
    expect(JSON.stringify(message)).not.toContain('お支払い待ち');
  });

  it('銀行振込の期限のお知らせには、期限と、注文のページを見るボタンを出す', () => {
    const json = JSON.stringify(ecFlexMessage({
      ...bankOrder, event_id: 'test-bank-reminder-1', event_type: 'ec.order.bank_transfer_reminder',
      order: { number: 'NEN-003', payment_deadline: '2026-08-25', detail_url: 'https://shop.example/orders/3' },
    }));
    expect(json).toContain('お支払い期限');
    expect(json).toContain('2026-08-25');
    expect(json).toContain('注文のページを見る');
  });

  it('お店の名前を出し、前の茶色と生成りの色を使わない', () => {
    const json = JSON.stringify(ecFlexMessage(bankOrder, { shopName: '見本ショップ' }));
    expect(json).toContain('見本ショップ');
    expect(json).not.toMatch(/#(FBF8F1|1B3A31|9A8060|E6DED0|D8C7A8)/i);
  });
});
