import { describe, expect, it } from 'vitest';
import { PAYMENT_STATUS, paymentBadge, withAmount } from './payment-status.js';

describe('支払いの札の共通の定義', () => {
  it('状態の言葉は一部返金を含む 5 つ', () => {
    expect(Object.values(PAYMENT_STATUS).map((item) => item.label)).toEqual(['未払い', '支払い済み', '一部返金', '返金済み', '期限切れ']);
  });
  it('口の値を札へ寄せる。一部返金・お店で払うを区別し、知らない値は出さない', () => {
    expect(['pending', 'unpaid', 'failed'].map((value) => paymentBadge(value)?.label)).toEqual(['未払い', '未払い', '未払い']);
    expect(paymentBadge('partially_refunded')).toEqual({ label: '一部返金', tone: 'neutral' });
    expect(paymentBadge('onsite')).toEqual({ label: 'お店で払う', tone: 'info' });
    expect(paymentBadge('mystery')).toBeNull();
  });
  it('金額つきの文', () => {
    expect(withAmount(PAYMENT_STATUS.paid.label, 8800)).toBe('支払い済み ¥8,800');
  });
});
