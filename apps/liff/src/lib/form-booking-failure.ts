/** フォームの回答から予約を入れられなかったときの、お客さまへの言葉と直し方。 */
export type FormBookingFailure = { message: string; fixAnswers: boolean };

const ANSWER_FALLBACK = 'お名前・電話番号と、お店が必須にしている項目を確かめてください。';

/**
 * 予約の口が「回答の中身」を理由に断った 400 を、直す所が分かる1文にする。
 * 同じ回答のまま取り直しても通らないので、fixAnswers で「回答を直す」へ案内する。
 * 当てはまらない失敗は null（呼び出し側の今までの言葉を使う）。
 */
export function formBookingAnswerFailure(err: unknown): FormBookingFailure | null {
  const { status, body } = (err ?? {}) as { status?: number; body?: { code?: unknown; error?: unknown; message?: unknown; fields?: unknown } };
  if (status !== 400 || !body) return null;
  const code = typeof body.code === 'string' ? body.code : typeof body.error === 'string' ? body.error : '';
  const fields = body.fields && typeof body.fields === 'object' ? Object.keys(body.fields) : [];
  if (code === 'form_contact_mismatch') {
    const label = fields.includes('customerPhone') ? '電話番号' : 'お名前';
    return { message: `${label}を入れる欄が2つ以上あり、違う内容が入っています。同じ${label}にそろえて、もう一度送ってください。`, fixAnswers: true };
  }
  if (code === 'invalid_customer_details' || code === 'invalid_reservation_answers') {
    // 口が返す message はお客さま向けの短い1文（欄の名前と直し方）。長すぎる・空のときは汎用の言葉にする。
    const detail = typeof body.message === 'string' && body.message.trim() && body.message.length <= 120 ? body.message.trim() : ANSWER_FALLBACK;
    return { message: `${detail.endsWith('。') ? detail : `${detail}。`}回答を直して、もう一度送ってください。`, fixAnswers: true };
  }
  return null;
}

/** 店がアレルギーを必須にしていて、フォームに答えが無かった。席は押さえたまま、終わりの画面で選んでもらう。 */
export type FormBookingAllergyNeed = { message: string; label: string; options: string[] };
export function formBookingAllergyNeed(err: unknown): FormBookingAllergyNeed | null {
  const { status, body } = (err ?? {}) as { status?: number; body?: { code?: unknown; error?: unknown; message?: unknown; allergyLabel?: unknown; allergyOptions?: unknown } };
  if (status !== 400 || !body) return null;
  const code = typeof body.code === 'string' ? body.code : typeof body.error === 'string' ? body.error : '';
  if (code !== 'allergy_required') return null;
  const label = typeof body.allergyLabel === 'string' && body.allergyLabel.trim() ? body.allergyLabel.trim() : 'アレルギー';
  const options = Array.isArray(body.allergyOptions) ? body.allergyOptions.filter((value): value is string => typeof value === 'string') : [];
  return { message: `ご予約には${label}の回答が必要です。選んでから予約してください。`, label, options };
}
