import { describe, expect, it } from 'vitest';
// @ts-expect-error Shopify へ置く部品は JavaScript のまま配る。
import { returnUrl } from '../../integrations/shopify/line-return/src/return-url.js';

const attempt = 'a'.repeat(32);
const good = `https://liff.line.me/1234567890-AbcdEfgh/?page=shopping&paid=${attempt}`;
const read = (value: string) => returnUrl([{ key: '_musubo', value: 'x' }, { key: '_musubo_return', value }]);

describe('支払いの完了の画面の［LINEに戻る］', () => {
  it('LINE のショッピングから来た注文は、その支払いへ戻る', () => expect(read(good)).toBe(good));
  it('お店のサイトで買った注文には出さない', () => expect(returnUrl([])).toBeNull());
  it.each([
    'https://example.com/?page=shopping&paid=' + attempt,
    'https://liff.line.me.example.com/1234567890-AbcdEfgh/?page=shopping&paid=' + attempt,
    'javascript:alert(1)',
    'https://liff.line.me/1234567890-AbcdEfgh/?page=booking',
  ])('ほかの行き先は使わない（%s）', (value) => expect(read(value)).toBeNull());
});
