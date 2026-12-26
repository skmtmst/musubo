import { describe, expect, it } from 'vitest';
import { SEAT_FORM_BOOKING_TEXT as T, seatFormBookingFailure, seatFormBookingSend, seatFormBookingSuccess } from './seat-form-booking-outcome.js';

const picked = '2026-10-12T09:00:00.000Z';
const other = '2026-10-12T10:00:00.000Z';
const ebi = [{ kind: 'option' as const, value: 'えび' }];
const err = (status: unknown, body: unknown) => ({ status, body });
const confirmed = { status: 'confirmed', startsAt: other };
const stopped = (message: string, fixAnswers = false) => ({ kind: 'stop', message, fixAnswers });

describe('送る組', () => {
  const base = { formId: 'f', blockId: 'b', submissionKey: 'k' };
  it('品目を選んだ時は品目だけ、選んでいない時は未回答の印だけを持つ', () => {
    expect(seatFormBookingSend(base, ebi)).toEqual({ ...base, allergies: ebi });
    expect(seatFormBookingSend(base)).toEqual({ ...base, allergyUnanswered: true });
    expect(seatFormBookingSend(base, [])).toEqual({ ...base, allergyUnanswered: true });
  });
  it('控えた組は凍っていて、あとから一部だけ抜いたり変えたりできない', () => {
    const sent = seatFormBookingSend(base, ebi) as unknown as { allergies: Array<{ value: string }>; submissionKey: string };
    expect(Object.isFrozen(sent)).toBe(true);
    expect(() => { delete (sent as { allergies?: unknown }).allergies; }).toThrow();
    expect(() => { sent.allergies.push({ value: '卵' }); }).toThrow();
    expect(() => { sent.allergies[0]!.value = '卵'; }).toThrow();
    expect(() => { sent.submissionKey = 'other'; }).toThrow();
  });
  it('選んだ品目の元の配列をあとで変えても、控えた組は変わらない', () => {
    const chosen = [{ kind: 'option' as const, value: '卵' }];
    const sent = seatFormBookingSend(base, chosen);
    chosen[0]!.value = 'えび';
    expect(sent.allergies).toEqual([{ kind: 'option', value: '卵' }]);
  });
});

// 対応表（lib/seat-form-booking-outcome.ts の頭の表）の升を、上から順に全部確かめる。
describe('フォームの席予約：HTTP の状態 × お店の返事 → 画面', () => {
  it.each([
    ['200・予約 confirmed', confirmed, { kind: 'booked', startsAt: other, saved: null, conflict: false }],
    ['200・予約 cancelled', { status: 'cancelled', startsAt: picked }, stopped(T.cancelled, true)],
    ['200・予約 pending', { status: 'pending', startsAt: picked }, stopped(T.unknown)],
    ['200・予約 no_show', { status: 'no_show', startsAt: picked }, stopped(T.unknown)],
    ['200・状態なし', { startsAt: picked }, stopped(T.unknown)],
    ['200・予約なし', null, stopped(T.unknown)],
  ] as const)('%s', (_label, row, expected) => {
    expect(seatFormBookingSuccess(200, row, picked)).toEqual(expected);
  });

  it.each([201, 202, 204, 206])('200 以外の成功（%s）は、予約が受付済みでも確認できない', (status) => {
    expect(seatFormBookingSuccess(status, confirmed, picked)).toEqual(stopped(T.unknown));
  });

  it.each([
    ['409 request_conflict・confirmed＋予約 confirmed・保存済みと違う', err(409, { error: 'request_conflict', bookingCheck: 'confirmed', booking: confirmed, savedAllergies: ebi, savedAllergyNote: 'えび' }), { kind: 'booked', startsAt: other, saved: { allergies: ebi, allergyNote: 'えび' }, conflict: true }],
    ['409 request_conflict・confirmed＋予約 confirmed・保存済みの内容なし', err(409, { error: 'request_conflict', bookingCheck: 'confirmed', booking: confirmed }), { kind: 'booked', startsAt: other, saved: null, conflict: true }],
    ['409 request_conflict・cancelled', err(409, { error: 'request_conflict', bookingCheck: 'cancelled' }), stopped(T.cancelled, true)],
    ['409 request_conflict・not_confirmed', err(409, { error: 'request_conflict', bookingCheck: 'not_confirmed' }), stopped(T.notConfirmed)],
    ['409 request_conflict・unavailable', err(409, { error: 'request_conflict', bookingCheck: 'unavailable' }), stopped(T.unknown)],
    ['409 request_conflict・印なし', err(409, { error: 'request_conflict' }), stopped(T.unknown)],
    ['409 request_conflict・知らない印', err(409, { error: 'request_conflict', bookingCheck: 'maybe' }), stopped(T.unknown)],
    ['409 request_conflict・confirmed だが予約が受付済みでない', err(409, { error: 'request_conflict', bookingCheck: 'confirmed', booking: { status: 'cancelled', startsAt: picked } }), stopped(T.unknown)],
    ['409 slot_conflict・processing', err(409, { error: 'slot_conflict', bookingCheck: 'processing' }), { ...stopped(T.processing), recheck: true }],
    ['409 slot_conflict・cancelled', err(409, { error: 'slot_conflict', bookingCheck: 'cancelled' }), stopped(T.cancelled, true)],
    ['409 slot_conflict・unavailable', err(409, { error: 'slot_conflict', bookingCheck: 'unavailable' }), stopped(T.unknown)],
    ['409 slot_conflict・知らない印', err(409, { error: 'slot_conflict', bookingCheck: 'maybe' }), stopped(T.unknown)],
    ['409 slot_conflict（印なし：埋まった）', err(409, { error: 'slot_conflict' }), stopped(T.slotFull)],
    ['409 slot_conflict・conditions_changed（印なし）', err(409, { error: 'slot_conflict', reason: 'conditions_changed' }), stopped(T.conditionsChanged)],
    ['409 hold_expired', err(409, { error: 'hold_expired' }), stopped(T.holdExpired)],
    ['409 course_period_unavailable', err(409, { error: 'course_period_unavailable' }), stopped(T.coursePeriod)],
    ['409 reservation_form_changed', err(409, { error: 'reservation_form_changed' }), stopped(T.formChanged, true)],
    ['409 知らない理由', err(409, { error: 'version_conflict' }), stopped(T.unknown)],
    ['400 それ以外の理由', err(400, { error: 'saved_answer_required' }), stopped(T.refusedAnswers, true)],
    ['404', err(404, { error: 'not_found' }), stopped(T.notFound)],
    ['500', err(500, { error: 'booking_failed' }), stopped(T.unknown)],
    ['通信の失敗', new TypeError('Failed to fetch'), stopped(T.unknown)],
  ] as const)('%s', (_label, error, expected) => {
    expect(seatFormBookingFailure(error, picked)).toEqual(expected);
  });
});

// 表に無い返事が来た時：受付済み・取り消し・満席を、決めた状態コードと印がそろわないのに言わない。
describe('表に無い返事', () => {
  it.each([
    ['500 なのに request_conflict＋受付済みの印と予約', err(500, { error: 'request_conflict', bookingCheck: 'confirmed', booking: confirmed }), stopped(T.unknown)],
    ['503 なのに slot_conflict（満席と言わない）', err(503, { error: 'slot_conflict' }), stopped(T.unknown)],
    ['502 なのに取り消し済みの印', err(502, { error: 'request_conflict', bookingCheck: 'cancelled' }), stopped(T.unknown)],
    ['400 なのに request_conflict＋受付済みの印と予約', err(400, { error: 'request_conflict', bookingCheck: 'confirmed', booking: confirmed }), stopped(T.refusedAnswers, true)],
    ['404 なのに受付済みの印と予約', err(404, { error: 'request_conflict', bookingCheck: 'confirmed', booking: confirmed }), stopped(T.notFound)],
    ['409 request_conflict＋予約 confirmed だが印なし', err(409, { error: 'request_conflict', booking: confirmed }), stopped(T.unknown)],
    ['409 知らない理由＋受付済みの印と予約', err(409, { error: 'odd', bookingCheck: 'confirmed', booking: confirmed }), stopped(T.unknown)],
    ['409 slot_conflict＋受付済みの印と予約', err(409, { error: 'slot_conflict', bookingCheck: 'confirmed', booking: confirmed }), stopped(T.unknown)],
    ['状態が文字の "409"', err('409', { error: 'request_conflict', bookingCheck: 'confirmed', booking: confirmed }), stopped(T.unknown)],
    ['状態なし・本文なし', {}, stopped(T.unknown)],
    ['null', null, stopped(T.unknown)],
    ['409・本文が null', err(409, null), stopped(T.unknown)],
    ['409・本文が文字', err(409, 'request_conflict'), stopped(T.unknown)],
  ] as const)('%s', (_label, error, expected) => {
    expect(seatFormBookingFailure(error, picked)).toEqual(expected);
  });

  it('受付済みと言う文は、決めた状態コードと印がそろった升にしか出ない', () => {
    for (const text of Object.values(T)) expect(text).not.toMatch(/決まりました|受け付けています|承認待ち|確認待ち/);
  });
});
