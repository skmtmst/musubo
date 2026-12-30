import { describe, expect, it } from 'vitest';
import { responseValues } from './response-values.js';
describe('応答の非公開値の検査', () => {
  it('金額と偶然重なるUUIDでも、識別子と値を分ける', () => {
    expect(responseValues(JSON.stringify({ id: '12348800-1234-1234-1234-123456789012' }))).not.toContain('8800');
  });
  it.each([{ price: 8800 }, { nested: [{ amount: '8800円' }] }, { memo: '価格8800' }, { id: '8800' }, { other: '12348800-1234-1234-1234-123456789012' }])('識別子以外の漏れを見逃さない: %j', (body) => {
    expect(responseValues(JSON.stringify(body))).toContain('8800');
  });
});
