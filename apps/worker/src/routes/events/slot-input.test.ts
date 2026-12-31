import { describe, expect, it } from 'vitest';
import { compareSlotInstants, slotInstantsValid, validateSlotInput } from './slot-input.js';

describe('開催枠の暦日と時差', () => {
  it.each(['2027-02-30T10:00:00Z', '2027-02-29T10:00:00+09:00', '2028-04-31T10:00:00Z', '2027-10-01T10:00:00', '2027/10/01 10:00'])('実在しない日時や時差のない入力を断る: %s', starts_at => {
    expect(slotInstantsValid({ starts_at })).toBe(false);
  });
  it.each(['2028-02-29T10:00:00Z', '2027-02-28T10:00:00+09:00', '2027-02-28T10:00:00-05:00'])('実在する日時を受け取る: %s', starts_at => {
    expect(slotInstantsValid({ starts_at })).toBe(true);
  });
  it('混じった時差でも文字列の順序ではなく実時刻で範囲を検査する', () => {
    const starts_at = '2027-10-01T10:00:00+09:00';
    const ends_at = '2027-10-01T02:00:00Z';
    expect(compareSlotInstants(starts_at, ends_at)).toBeLessThan(0);
    expect(validateSlotInput({ starts_at, ends_at }, true)).toEqual({ ok: true });
    expect(validateSlotInput({ starts_at: ends_at, ends_at: starts_at }, true)).toEqual({ ok: false, code: 'invalid_slot_range' });
  });
  it('日時を変えない部分更新には日時を要求しない', () => {
    expect(slotInstantsValid({})).toBe(true);
    expect(validateSlotInput({ capacity: 2 }, false)).toEqual({ ok: true });
  });
});
