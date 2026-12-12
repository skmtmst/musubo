import { describe, expect, it } from 'vitest';
import { formAnswerInterpolationToken, parseFormAnswerInterpolation } from './interpolation-catalog.js';
import { isBroadcastWideInterpolation, isPerRecipientInterpolation, isSupportedInterpolation, needsPerRecipientDelivery, listInterpolations } from './interpolation.js';

describe('差し込みの分類と旧記法の互換', () => {
  it.each(['name', 'field.pet_name', 'answer:form_1:block-uuid', 'var.reservation_datetime', 'reservation.reservation_datetime', 'reservation.staff_name', 'var.course_name', 'var.menu_name', 'menu_name', 'var.guest_count', 'meet_url', 'reservation_datetime'])('相手ごとの値を一括送信に混ぜない: %s', (name) => {
    expect(isPerRecipientInterpolation(name)).toBe(true);
    expect(isBroadcastWideInterpolation(name)).toBe(false);
    expect(needsPerRecipientDelivery(`ご案内 {{ ${name} }}`)).toBe(true);
  });
  it.each(['account.name', 'liff_id', 'var.shop_hours', 'var.reservation_url', 'date+2:ymd', 'days_until:2027-01-01'])('共通値の既存の意味を保つ: %s', (name) => {
    expect(isPerRecipientInterpolation(name)).toBe(false);
    expect(isBroadcastWideInterpolation(name)).toBe(true);
    expect(isSupportedInterpolation(name)).toBe(true);
  });
  it('既存の店の別名はそのまま認識する', () => {
    expect(listInterpolations('{店の電話番号} {{予約ページ}}')).toEqual(['var.store_phone', 'var.reservation_url']);
  });
  it('回答は安定IDで往復し、解決経路の接続前には保存許可しない', () => {
    expect(formAnswerInterpolationToken('form-uuid', 'block_uuid')).toBe('{{answer:form-uuid:block_uuid}}');
    expect(parseFormAnswerInterpolation('answer:form-uuid:block_uuid')).toEqual({ formId: 'form-uuid', blockId: 'block_uuid' });
    expect(isSupportedInterpolation('answer:form-uuid:block_uuid')).toBe(false);
  });
  it.each(['answer::block', 'answer:form:', 'answer:form:block:more', 'answer:form:block.name', 'answer:form:../secret'])('不正参照は使わない: %s', (name) => {
    expect(parseFormAnswerInterpolation(name)).toBeNull();
    expect(() => formAnswerInterpolationToken('form', name)).toThrow('invalid_form_answer_reference');
  });
});
