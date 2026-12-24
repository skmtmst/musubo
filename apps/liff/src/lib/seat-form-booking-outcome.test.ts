import { describe, expect, it } from 'vitest';
import { SEAT_FORM_BOOKING_TEXT as T, seatFormBookingFailure, seatFormBookingSuccess } from './seat-form-booking-outcome.js';

const picked = '2026-10-12T09:00:00.000Z';
const other = '2026-10-12T10:00:00.000Z';
const ebi = [{ kind: 'option' as const, value: 'えび' }];
const err = (status: number, body: unknown) => ({ status, body });

// 対応表（lib/seat-form-booking-outcome.ts の頭の表）の升を、上から順に全部確かめる。
describe('フォームの席予約：お店の返事 → 画面', () => {
  it.each([
    ['200・予約 confirmed', { status: 'confirmed', startsAt: other }, { kind: 'booked', startsAt: other, saved: null, conflict: false }],
    ['200・予約 cancelled', { status: 'cancelled', startsAt: picked }, { kind: 'stop', message: T.cancelled, fixAnswers: true }],
    ['200・予約 pending', { status: 'pending', startsAt: picked }, { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['200・予約 no_show', { status: 'no_show', startsAt: picked }, { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['200・状態なし', { startsAt: picked }, { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['200・予約なし', null, { kind: 'stop', message: T.unknown, fixAnswers: false }],
  ] as const)('%s', (_label, row, expected) => {
    expect(seatFormBookingSuccess(row, picked)).toEqual(expected);
  });

  it.each([
    ['409 request_conflict・予約 confirmed（保存済みの内容つき）', err(409, { error: 'request_conflict', bookingCheck: 'confirmed', booking: { status: 'confirmed', startsAt: other }, savedAllergies: ebi, savedAllergyNote: 'えび' }), { kind: 'booked', startsAt: other, saved: { allergies: ebi, allergyNote: 'えび' }, conflict: true }],
    ['409 request_conflict・予約 confirmed（保存済みの内容なし）', err(409, { error: 'request_conflict', bookingCheck: 'confirmed', booking: { status: 'confirmed', startsAt: other } }), { kind: 'booked', startsAt: other, saved: null, conflict: true }],
    ['409 request_conflict・bookingCheck cancelled', err(409, { error: 'request_conflict', bookingCheck: 'cancelled' }), { kind: 'stop', message: T.cancelled, fixAnswers: true }],
    ['409 request_conflict・bookingCheck not_confirmed', err(409, { error: 'request_conflict', bookingCheck: 'not_confirmed' }), { kind: 'stop', message: T.notConfirmed, fixAnswers: false }],
    ['409 request_conflict・bookingCheck unavailable', err(409, { error: 'request_conflict', bookingCheck: 'unavailable' }), { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['409 request_conflict・予約も印もない', err(409, { error: 'request_conflict' }), { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['409 request_conflict・不明な印', err(409, { error: 'request_conflict', bookingCheck: 'maybe' }), { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['409 request_conflict・予約が受付済みでない', err(409, { error: 'request_conflict', booking: { status: 'cancelled', startsAt: picked } }), { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['409 hold_expired', err(409, { error: 'hold_expired' }), { kind: 'stop', message: T.holdExpired, fixAnswers: false }],
    ['409 slot_conflict（埋まった）', err(409, { error: 'slot_conflict' }), { kind: 'stop', message: T.slotFull, fixAnswers: false }],
    ['409 slot_conflict（受付の内容が変わった）', err(409, { error: 'slot_conflict', reason: 'conditions_changed' }), { kind: 'stop', message: T.conditionsChanged, fixAnswers: false }],
    ['409 course_period_unavailable', err(409, { error: 'course_period_unavailable' }), { kind: 'stop', message: T.coursePeriod, fixAnswers: false }],
    ['409 reservation_form_changed', err(409, { error: 'reservation_form_changed' }), { kind: 'stop', message: T.formChanged, fixAnswers: true }],
    ['400・それ以外の理由', err(400, { error: 'saved_answer_required' }), { kind: 'stop', message: T.refusedAnswers, fixAnswers: true }],
    ['404', err(404, { error: 'not_found' }), { kind: 'stop', message: T.notFound, fixAnswers: false }],
    ['500', err(500, { error: 'booking_failed' }), { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['409 知らない理由', err(409, { error: 'version_conflict' }), { kind: 'stop', message: T.unknown, fixAnswers: false }],
    ['通信の失敗', new TypeError('Failed to fetch'), { kind: 'stop', message: T.unknown, fixAnswers: false }],
  ] as const)('%s', (_label, error, expected) => {
    expect(seatFormBookingFailure(error, picked)).toEqual(expected);
  });

  it('受付済みと言う文は、お店が予約そのものを confirmed で返した升にしか出ない', () => {
    const texts = Object.values(T);
    for (const text of texts) expect(text).not.toMatch(/決まりました|受け付けています|承認待ち|確認待ち/);
  });
});
