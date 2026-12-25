/**
 * お客さまのアレルギーの選び方（席の予約の確認など）。画面から切り離して試験する。
 * 決まりは管理画面の選び方と同じ：「なし」と、ほかは同時に選べない。候補に無い物は「そのほか」に書く。
 * 書いた文字を勝手に区切ったり、別の候補へ置き換えたりしない（表記ゆれの既存の正規化だけ使う）。
 */
import { restaurantReservationAllergyAnswer, isAllergyNoneWord, sameAllergen, normalizeAllergen, pickRestaurantReservationAllergies, restaurantReservationAllergyLabels, restaurantReservationOtherProblem, RESTAURANT_RESERVATION_ALLERGY_CODES, RESTAURANT_RESERVATION_OTHER_MAX, type RestaurantReservationAllergy } from '@line-crm/shared';

export const ALLERGY_NONE = 'なし';
export const ALLERGY_NONE_LABEL = 'アレルギーなし';
export const ALLERGY_OTHER_LABEL = 'そのほか（自由に書く）';
export const ALLERGY_OTHER_MAX = RESTAURANT_RESERVATION_OTHER_MAX;
export const ALLERGY_MAX_ITEMS = 32;

/** 選んだ候補（「なし」を含む）と「そのほか」。選択をやめた「そのほか」の文字は、もう一度選ぶ時のために残す。 */
export interface AllergyDraft {
  picked: string[];
  otherOn: boolean;
  otherText: string;
}
export const EMPTY_ALLERGY_DRAFT: AllergyDraft = { picked: [], otherOn: false, otherText: '' };

const OTHER_MARK = { kind: 'other', value: '' } as const;
function items(draft: AllergyDraft): RestaurantReservationAllergy[] {
  return [...draft.picked.map(value => ({ kind: 'option' as const, value })), ...(draft.otherOn ? [OTHER_MARK] : [])];
}

/** 1つ押したあとの形。value が null のときは「そのほか」。 */
export function toggleAllergyChoice(draft: AllergyDraft, value: string | null): AllergyDraft {
  const previous = items(draft);
  const on = value === null ? draft.otherOn : draft.picked.includes(value);
  const target: RestaurantReservationAllergy = value === null ? OTHER_MARK : { kind: 'option', value };
  const next = on
    ? previous.filter(item => item.kind !== target.kind || item.value !== target.value)
    : [...previous, target];
  const picked = pickRestaurantReservationAllergies(previous, next);
  return {
    picked: picked.filter(item => item.kind === 'option').map(item => item.value),
    otherOn: picked.some(item => item.kind === 'other'),
    otherText: draft.otherText,
  };
}

/** 押す欄に出す中身（「卵、えび、その他：キウイ」）。何も選んでいなければ空。お店の画面と同じ書き方。 */
export function allergyDraftText(draft: AllergyDraft): string {
  return allergyDraftItems(draft).join('、');
}
/** 押す欄に出す品目の並び（品目ごとに折り返すため）。 */
export function allergyDraftItems(draft: AllergyDraft): string[] {
  const list: RestaurantReservationAllergy[] = draft.picked.map(value => ({ kind: 'option', value }));
  const other = draft.otherText.trim();
  if (draft.otherOn && other) list.push({ kind: 'other', value: other });
  return restaurantReservationAllergyLabels(list).map(label => label === ALLERGY_NONE ? ALLERGY_NONE_LABEL : label);
}

/** 並べる候補：「なし」、店の候補、前の候補で選んだままの物（店の候補から外れても消さない）。 */
export function allergyRows(options: readonly string[], draft: AllergyDraft): string[] {
  const rows = [ALLERGY_NONE, ...options.filter(option => option !== ALLERGY_NONE)];
  for (const value of draft.picked) if (!rows.includes(value)) rows.push(value);
  return rows;
}

export type AllergyPayload = { ok: true; allergies: RestaurantReservationAllergy[] } | { ok: false; problem: string };
/**
 * 送る形。options は店の今の候補（分からない時は undefined）。
 * 店の候補に無い選んだ物は「そのほか」として送る（候補が変わっても選んだ内容を落とさない）。
 * asOther が true の時は、候補を確かめられないので「なし」以外をすべて「そのほか」で送る。
 */
export function allergyPayload(draft: AllergyDraft, options: readonly string[] | undefined, asOther = false): AllergyPayload {
  const list: RestaurantReservationAllergy[] = [];
  for (const value of draft.picked) {
    if (value === ALLERGY_NONE) list.push({ kind: 'option', value });
    else list.push({ kind: !asOther && (!options || options.includes(value)) ? 'option' : 'other', value });
  }
  if (draft.otherOn) {
    const text = draft.otherText.trim();
    // 空（「その他：」だけも）・長さ・読み取れない文字は、サーバーと同じ関数・同じ数え方（整えた後の文字）で見る。
    const problem = restaurantReservationOtherProblem(text);
    if (problem) return { ok: false, problem };
    // 「なし」の言い方（無し・特になし など、決めた一覧に完全一致）を書いた時は、「アレルギーなし」を選んでもらう（窓の中で直せる）。
    if (isAllergyNoneWord(text)) return { ok: false, problem: 'アレルギーがない場合は「アレルギーなし」を選んでください' };
    const normalized = normalizeAllergen(text, options ?? []);
    list.push(!asOther && options?.includes(normalized) ? { kind: 'option', value: normalized } : { kind: 'other', value: text });
  }
  // 同じ食材を候補と「そのほか」の両方に入れても1つにする（お店と同じ関数：種類→整えた後の文字の順に比べる）。
  const unique: RestaurantReservationAllergy[] = [];
  for (const item of list) if (!unique.some(kept => sameAllergen(normalizeAllergen(kept.value, options ?? []), normalizeAllergen(item.value, options ?? [])))) unique.push(item);
  if (unique.length > ALLERGY_MAX_ITEMS) return { ok: false, problem: `アレルギーは${ALLERGY_MAX_ITEMS}個まで選べます` };
  return { ok: true, allergies: unique };
}

/** お店の候補が変わった・確かめられなかったので断られたか（候補を読み直す・「そのほか」で送り直す）。 */
export function allergyRejected(error: unknown): boolean {
  return allergyRejectionCode(error) === RESTAURANT_RESERVATION_ALLERGY_CODES.option_unavailable;
}
/** 書き方の直し・「なし」の矛盾で断られた時の、欄の下に出す理由。候補の変更とは分ける。 */
export function allergyInputProblem(error: unknown): string | null {
  const code = allergyRejectionCode(error);
  if (code !== RESTAURANT_RESERVATION_ALLERGY_CODES.other_text && code !== RESTAURANT_RESERVATION_ALLERGY_CODES.none_with_others) return null;
  const message = (error as { body?: { message?: unknown } })?.body?.message;
  return typeof message === 'string' && message.trim() && message.length <= 120 ? message.trim() : 'アレルギーの内容を確かめてください';
}
function allergyRejectionCode(error: unknown): string | null {
  const e = error as { status?: number; code?: unknown; body?: { code?: unknown; error?: unknown } } | null;
  if (e?.status !== 400) return null;
  const code = e.code ?? e.body?.code ?? e.body?.error;
  return typeof code === 'string' ? code : null;
}

/**
 * 確定済みの予約へ違うアレルギーを送り直して断られた時（409）の案内。席の予約・フォームからの予約で同じ文。
 * 保存済みの内容が返っていれば、それを見せて前の内容のままと伝える。無ければ、あとの変更が届いていないことだけを伝える。
 */
export function allergyKeptNotice(label: string, saved: { allergies?: readonly RestaurantReservationAllergy[] | null; allergyNote?: string | null } | null): string {
  if (!saved) return 'ご予約はすでに受け付けています。あとから変えた内容はお店に届いていません。変える場合はお店へご連絡ください。';
  return `ご予約はすでに受け付けています。${label}は前の内容（${restaurantReservationAllergyAnswer({ allergies: saved.allergies ?? null, allergyNote: saved.allergyNote ?? null }).text ?? '未回答'}）のままです。変えたい時はお店へご連絡ください。`;
}
