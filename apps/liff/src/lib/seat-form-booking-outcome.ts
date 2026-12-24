import type { RestaurantReservationAllergy } from '@line-crm/shared';

/**
 * フォームから入れた席の予約について、お店（サーバー）の返事を画面の文に直す対応表。
 *
 * 決まり：画面が「受付済み」と言えるのは、お店が「この送信の鍵で作った予約そのもの」を状態つきで返した時だけ。
 * 日時・人数・コースの似た予約から推測しない。照合に失敗した・分からない時は「確認できません」と言い、
 * 取り消し済み・断られた・期限切れは、その状態の文をそのまま出す（承認待ちにしない）。
 *
 * | お店の返事                                      | 画面                                   | ボタン           |
 * | ----------------------------------------------- | -------------------------------------- | ---------------- |
 * | 200・予約 confirmed                             | 受付済み（決まりました）               | —                |
 * | 200・予約 cancelled                             | 取り消されています                     | 回答を直す       |
 * | 200・予約 それ以外の状態／状態なし               | 確認できません                         | 予約を取り直す   |
 * | 409 request_conflict・予約 confirmed             | 受付済み＋変えた内容は届いていない     | —                |
 * | 409 request_conflict・bookingCheck cancelled     | 取り消されています                     | 回答を直す       |
 * | 409 request_conflict・bookingCheck not_confirmed | 受け付けられませんでした               | 予約を取り直す   |
 * | 409 request_conflict・bookingCheck unavailable   | 確認できません                         | 予約を取り直す   |
 * | 409 request_conflict・予約も印もない／不明な印   | 確認できません                         | 予約を取り直す   |
 * | 409 hold_expired                                | お取りしていた時間が過ぎました         | 予約を取り直す   |
 * | 409 slot_conflict（埋まった）                    | ほかの方の予約で埋まりました           | 予約を取り直す   |
 * | 409 slot_conflict（受付の内容が変わった）        | お店の受付の内容が変わりました         | 予約を取り直す   |
 * | 409 course_period_unavailable                   | このコースは選んだ時刻にはありません   | 予約を取り直す   |
 * | 409 reservation_form_changed                    | 予約フォームが更新されました           | 回答を直す       |
 * | 400・回答の中身が理由（アレルギー・必須の項目） | 呼び出し側が先に欄の下へ理由を出す     | 回答を直す       |
 * | 400・それ以外の理由                             | 受け付けられませんでした（回答を確かめる）| 回答を直す     |
 * | 404（お店・フォーム・予約の欄が見つからない）    | 受け付けられませんでした（お店へ）     | 日時を選び直す   |
 * | それ以外（500・通信の失敗・知らない理由）       | 確認できません                         | 予約を取り直す   |
 *
 * 「予約を取り直す」は同じ送信の鍵で送り直すので、二重の予約にはならない（お店が同じ鍵の予約を返す）。
 */

export type SeatBookingRow = { status?: string; startsAt?: string } | null | undefined;

export type SeatFormBookingOutcome =
  | { kind: 'booked'; startsAt: string; saved: { allergies: RestaurantReservationAllergy[] | null; allergyNote: string | null } | null; conflict: boolean }
  | { kind: 'stop'; message: string; fixAnswers: boolean };

const SAVED = '回答は保存されています。';
export const SEAT_FORM_BOOKING_TEXT = {
  cancelled: 'このご予約は取り消されています。改めて予約する時は、回答を直して日時を選び直してください。',
  unknown: `ご予約を受け付けたか確認できませんでした。少し待ってから「予約を取り直す」を押してください。${SAVED}`,
  notConfirmed: `このご予約は受け付けられませんでした。日時を選び直してください。${SAVED}`,
  holdExpired: `お取りしていた時間が過ぎました。日時を選び直してください。${SAVED}`,
  slotFull: `この時刻はほかの方の予約で埋まりました。日時を選び直してください。${SAVED}`,
  conditionsChanged: `お店の受付の内容が変わりました。日時を選び直してください。${SAVED}`,
  coursePeriod: `このコースは選んだ時刻にはご用意していません。日時を選び直してください。${SAVED}`,
  formChanged: `お店の予約フォームが更新されました。回答を確かめて、もう一度送ってください。${SAVED}`,
  refusedAnswers: `このご予約は受け付けられませんでした。回答を確かめて、もう一度送ってください。${SAVED}`,
  notFound: `このご予約は受け付けられませんでした。お店へお問い合わせください。${SAVED}`,
} as const;

const stop = (message: string, fixAnswers = false): SeatFormBookingOutcome => ({ kind: 'stop', message, fixAnswers });

/** 予約の口が 200 で返した予約。状態が confirmed の時だけ受付済み。 */
export function seatFormBookingSuccess(row: SeatBookingRow, pickedStartsAt: string): SeatFormBookingOutcome {
  if (row?.status === 'confirmed') return { kind: 'booked', startsAt: row.startsAt ?? pickedStartsAt, saved: null, conflict: false };
  if (row?.status === 'cancelled') return stop(SEAT_FORM_BOOKING_TEXT.cancelled, true);
  return stop(SEAT_FORM_BOOKING_TEXT.unknown);
}

/**
 * 予約の口が断った・届かなかった時。回答の中身が理由の 400（アレルギー・必須の項目）は、呼び出し側が先に欄の下へ
 * 理由を出す。ここへ来た物は必ずこの表のどれかの文になる。
 */
export function seatFormBookingFailure(err: unknown, pickedStartsAt: string): SeatFormBookingOutcome {
  const { status, body } = (err ?? {}) as {
    status?: number;
    body?: { error?: unknown; code?: unknown; reason?: unknown; bookingCheck?: unknown; booking?: SeatBookingRow; savedAllergies?: RestaurantReservationAllergy[] | null; savedAllergyNote?: string | null };
  };
  if (status === 400) return stop(SEAT_FORM_BOOKING_TEXT.refusedAnswers, true);
  if (status === 404) return stop(SEAT_FORM_BOOKING_TEXT.notFound);
  const code = typeof body?.error === 'string' ? body.error : typeof body?.code === 'string' ? body.code : '';
  if (code === 'request_conflict') {
    if (body?.booking?.status === 'confirmed') {
      return {
        kind: 'booked',
        startsAt: body.booking.startsAt ?? pickedStartsAt,
        saved: body.savedAllergies !== undefined ? { allergies: body.savedAllergies ?? null, allergyNote: body.savedAllergyNote ?? null } : null,
        conflict: true,
      };
    }
    if (body?.bookingCheck === 'cancelled') return stop(SEAT_FORM_BOOKING_TEXT.cancelled, true);
    if (body?.bookingCheck === 'not_confirmed') return stop(SEAT_FORM_BOOKING_TEXT.notConfirmed);
    return stop(SEAT_FORM_BOOKING_TEXT.unknown);
  }
  if (code === 'hold_expired') return stop(SEAT_FORM_BOOKING_TEXT.holdExpired);
  if (code === 'slot_conflict') return stop(body?.reason === 'conditions_changed' ? SEAT_FORM_BOOKING_TEXT.conditionsChanged : SEAT_FORM_BOOKING_TEXT.slotFull);
  if (code === 'course_period_unavailable') return stop(SEAT_FORM_BOOKING_TEXT.coursePeriod);
  if (code === 'reservation_form_changed') return stop(SEAT_FORM_BOOKING_TEXT.formChanged, true);
  return stop(SEAT_FORM_BOOKING_TEXT.unknown);
}
