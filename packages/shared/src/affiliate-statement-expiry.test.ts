import { describe, expect, it } from 'vitest';
import { extendedStatementExpiresAt, extendedStatementUntilText } from './affiliate-statement-expiry';

describe('延ばした明細の期限', () => {
  it.each([
    ['日本時間の昼', '2026-12-01T03:00:00.000Z', '2026-12-31T14:59:59.999Z', '12/31'],
    ['日本時間0時の1ミリ秒前は、前の日から数える', '2026-11-30T14:59:59.999Z', '2026-12-30T14:59:59.999Z', '12/30'],
    ['日本時間0時ちょうどは、その日から数える', '2026-11-30T15:00:00.000Z', '2026-12-31T14:59:59.999Z', '12/31'],
    ['UTCではまだ前の日でも、日本時間の日付で数える', '2026-12-01T15:00:00.000Z', '2027-01-01T14:59:59.999Z', '2027/1/1'],
    ['大みそかの夜に延ばすと、年明けの日付に年が付く', '2026-12-31T14:30:00.000Z', '2027-01-30T14:59:59.999Z', '2027/1/30'],
    ['月末の31日から延ばしても、30日後の日付になる', '2027-01-31T03:00:00.000Z', '2027-03-02T14:59:59.999Z', '3/2'],
    ['うるう年の2月末から延ばす', '2028-02-29T03:00:00.000Z', '2028-03-30T14:59:59.999Z', '3/30'],
  ])('30日後の日本時間のその日の終わりになり、文も同じ日付になる（%s）', (_name, now, expiresAt, text) => {
    expect(extendedStatementExpiresAt(new Date(now))).toBe(expiresAt);
    expect(extendedStatementUntilText(expiresAt)).toBe(text);
  });

  it('その日の終わりまで開け、次の日の0時には切れている', () => {
    const expiresAt = extendedStatementExpiresAt(new Date('2026-12-24T01:00:00.000Z'));
    const lastMoment = Date.parse('2027-01-23T23:59:59.999+09:00');
    expect(Date.parse(expiresAt)).toBe(lastMoment);
    expect(Date.parse(expiresAt)).toBeLessThan(Date.parse('2027-01-24T00:00:00.000+09:00'));
  });
});
