import type { RestaurantReservationAllergy } from '@line-crm/shared';

/**
 * フォームから入れた席の予約：送る組と、お店（サーバー）の返事 → 画面の文の対応表。
 *
 * 決まり：画面が「受付済み」と言えるのは、決めた HTTP の状態（200／409）と、お店の結果の印が両方そろい、
 * お店が「この送信の鍵で作った予約そのもの」を受付済みで返した時だけ。日時・人数・コースの似た予約から推測しない。
 * 照合に失敗した・分からない時は「確認できません」。取り消し済み・断られた・期限切れは、その状態の文をそのまま出す。
 *
 * 送る組（SeatFormBookingSend）：鍵（回答の送信の鍵）・予約の欄・終わりの画面のアレルギーを1つにまとめ、凍らせて欄ごとに控える。
 * 予約の欄が複数（別の店・同じ店）ある時も、品目・項目名・保存済みの案内は欄ごと。1つの答えを別の欄へ使い回さない。
 * 取り直しは控えた組をそのまま送る（一部だけ抜いて送れない）。日時・人数・コースは鍵の回答からお店が読むので、組と一緒に決まる。
 * 終わりの画面で一度も答えていない時だけ「未回答の印」（allergyUnanswered:true）を送り、その時だけお店は保存済みと比べない。
 *
 * | HTTP | お店の返事（error・印）                     | 送った組と保存済み | 画面                                     | ボタン     |
 * | ---- | -------------------------------------------- | ------------------ | ---------------------------------------- | ---------- |
 * | 200  | 予約 confirmed                               | 同じ（または比べない） | 受付済み（決まりました）               | —          |
 * | 200  | 予約 cancelled                               | —                  | 取り消されています                       | 回答を直す |
 * | 200  | 予約 それ以外の状態／状態なし／予約なし      | —                  | 確認できません                           | 取り直す   |
 * | 201・202 など 200 以外の成功（本文に何があっても） | —            | 確認できません                           | 取り直す   |
 * | 409  | request_conflict・confirmed＋予約 confirmed  | 違う               | 受付済み＋変えた内容は届いていない（保存済みを見せる） | — |
 * | 409  | request_conflict・cancelled                  | —                  | 取り消されています                       | 回答を直す |
 * | 409  | request_conflict・not_confirmed              | —                  | 受け付けられませんでした                 | 取り直す   |
 * | 409  | request_conflict・unavailable／印なし／知らない印／予約が受付済みでない | — | 確認できません            | 取り直す   |
 * | 409  | slot_conflict・processing（同じ鍵の同時送信）| —                  | 1回だけ自動で同じ組を送り直す→まだなら処理中 | 取り直す |
 * | 409  | slot_conflict・cancelled                     | —                  | 取り消されています                       | 回答を直す |
 * | 409  | slot_conflict・unavailable／知らない印       | —                  | 確認できません                           | 取り直す   |
 * | 409  | slot_conflict（印なし：埋まった）            | —                  | ほかの方の予約で埋まりました             | 取り直す   |
 * | 409  | slot_conflict・reason conditions_changed（印なし） | —            | お店の受付の内容が変わりました           | 取り直す   |
 * | 409  | hold_expired                                 | —                  | お取りしていた時間が過ぎました           | 取り直す   |
 * | 409  | course_period_unavailable                    | —                  | このコースは選んだ時刻にはありません     | 取り直す   |
 * | 409  | reservation_form_changed                     | —                  | 予約フォームが更新されました             | 回答を直す |
 * | 409  | 知らない理由                                 | —                  | 確認できません                           | 取り直す   |
 * | 400  | 回答の中身（アレルギー・必須の項目）         | —                  | 呼び出し側が先に欄の下へ理由を出す       | 回答を直す |
 * | 400  | それ以外（本文に何があっても）               | —                  | 受け付けられませんでした（回答を確かめる）| 回答を直す |
 * | 404  | 本文に何があっても                           | —                  | 受け付けられませんでした（お店へ）       | 取り直す   |
 * | 500・そのほかの状態・通信の失敗（本文に何があっても） | —         | 確認できません                           | 取り直す   |
 *
 * 「取り直す」＝［予約を取り直す］＋［日時を選び直す］。控えた同じ組を送るので二重の予約にはならない。
 */

export type SeatFormBookingSend = Readonly<
  { formId: string; blockId: string; submissionKey: string } & (
    | { allergies: readonly RestaurantReservationAllergy[]; allergyUnanswered?: never }
    | { allergyUnanswered: true; allergies?: never }
  )
>;

/** 送る組を作って凍らせる。品目があれば品目、無ければ未回答の印（どちらか1つだけ）。 */
export function seatFormBookingSend(base: { formId: string; blockId: string; submissionKey: string }, allergies?: readonly RestaurantReservationAllergy[]): SeatFormBookingSend {
  return Object.freeze(allergies?.length
    ? { ...base, allergies: Object.freeze(allergies.map(item => Object.freeze({ ...item }))) }
    : { ...base, allergyUnanswered: true as const });
}

export type SeatBookingRow = { status?: string; startsAt?: string } | null | undefined;

export type SeatFormBookingOutcome =
  | { kind: 'booked'; startsAt: string; saved: { allergies: RestaurantReservationAllergy[] | null; allergyNote: string | null } | null; conflict: boolean }
  | { kind: 'stop'; message: string; fixAnswers: boolean; recheck?: boolean };

const SAVED = '回答は保存されています。';
export const SEAT_FORM_BOOKING_TEXT = {
  cancelled: 'このご予約は取り消されています。改めて予約する時は、回答を直して日時を選び直してください。',
  unknown: `ご予約を受け付けたか確認できませんでした。少し待ってから「予約を取り直す」を押してください。${SAVED}`,
  processing: `ご予約を処理しています。少し待ってから「予約を取り直す」を押してください。${SAVED}`,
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

/** 予約の口が成功で返した予約。HTTP が 200 で、状態が confirmed の時だけ受付済み。200 以外の成功（201・202 など）は確認できない。 */
export function seatFormBookingSuccess(httpStatus: number, row: SeatBookingRow, pickedStartsAt: string): SeatFormBookingOutcome {
  if (httpStatus !== 200) return stop(SEAT_FORM_BOOKING_TEXT.unknown);
  if (row?.status === 'confirmed') return { kind: 'booked', startsAt: row.startsAt ?? pickedStartsAt, saved: null, conflict: false };
  if (row?.status === 'cancelled') return stop(SEAT_FORM_BOOKING_TEXT.cancelled, true);
  return stop(SEAT_FORM_BOOKING_TEXT.unknown);
}

/**
 * 予約の口が断った・届かなかった時。回答の中身が理由の 400（アレルギー・必須の項目）は、呼び出し側が先に欄の下へ
 * 理由を出す。ここへ来た物は必ずこの表のどれかの文になる。状態が 409 でない返事は、本文に何があっても受付済みにしない。
 */
export function seatFormBookingFailure(err: unknown, pickedStartsAt: string): SeatFormBookingOutcome {
  const { status, body } = (err ?? {}) as {
    status?: unknown;
    body?: { error?: unknown; code?: unknown; reason?: unknown; bookingCheck?: unknown; booking?: SeatBookingRow; savedAllergies?: RestaurantReservationAllergy[] | null; savedAllergyNote?: string | null } | null;
  };
  if (status === 400) return stop(SEAT_FORM_BOOKING_TEXT.refusedAnswers, true);
  if (status === 404) return stop(SEAT_FORM_BOOKING_TEXT.notFound);
  if (status !== 409) return stop(SEAT_FORM_BOOKING_TEXT.unknown);
  const code = typeof body?.error === 'string' ? body.error : typeof body?.code === 'string' ? body.code : '';
  const check = body?.bookingCheck;
  if (code === 'request_conflict') {
    if (check === 'confirmed' && body?.booking?.status === 'confirmed') {
      return {
        kind: 'booked',
        startsAt: body.booking.startsAt ?? pickedStartsAt,
        saved: body.savedAllergies !== undefined ? { allergies: body.savedAllergies ?? null, allergyNote: body.savedAllergyNote ?? null } : null,
        conflict: true,
      };
    }
    if (check === 'cancelled') return stop(SEAT_FORM_BOOKING_TEXT.cancelled, true);
    if (check === 'not_confirmed') return stop(SEAT_FORM_BOOKING_TEXT.notConfirmed);
    return stop(SEAT_FORM_BOOKING_TEXT.unknown);
  }
  if (code === 'slot_conflict') {
    // 同じ鍵の同時送信（お店が自分の予約を見つけた）：満席と言わず、自分の結果を読み直す。
    if (check === 'processing') return { kind: 'stop', message: SEAT_FORM_BOOKING_TEXT.processing, fixAnswers: false, recheck: true };
    if (check === 'cancelled') return stop(SEAT_FORM_BOOKING_TEXT.cancelled, true);
    if (check !== undefined) return stop(SEAT_FORM_BOOKING_TEXT.unknown);
    return stop(body?.reason === 'conditions_changed' ? SEAT_FORM_BOOKING_TEXT.conditionsChanged : SEAT_FORM_BOOKING_TEXT.slotFull);
  }
  if (code === 'hold_expired') return stop(SEAT_FORM_BOOKING_TEXT.holdExpired);
  if (code === 'course_period_unavailable') return stop(SEAT_FORM_BOOKING_TEXT.coursePeriod);
  if (code === 'reservation_form_changed') return stop(SEAT_FORM_BOOKING_TEXT.formChanged, true);
  return stop(SEAT_FORM_BOOKING_TEXT.unknown);
}
