/**
 * お客さまのアレルギーの選び方（席の予約の確認など）。画面から切り離して試験する。
 * 決まりは管理画面の選び方と同じ：「なし」と、ほかは同時に選べない。候補に無い物は「そのほか」に書く。
 * 書いた文字を勝手に区切ったり、別の候補へ置き換えたりしない（表記ゆれの既存の正規化だけ使う）。
 */
import { normalizeAllergen, pickRestaurantReservationAllergies, restaurantReservationAllergyLabels, type RestaurantReservationAllergy } from '@line-crm/shared';

export const ALLERGY_NONE = 'なし';
export const ALLERGY_OTHER_LABEL = 'そのほか（自由に書く）';
export const ALLERGY_OTHER_MAX = 100;
export const ALLERGY_MAX_ITEMS = 32;

/** 選んだ候補（「なし」を含む）と「そのほか」。外した「そのほか」の文字は、選び直したときのために残す。 */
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
  return restaurantReservationAllergyLabels(list);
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
    if (!text) return { ok: false, problem: 'そのほかのアレルギーを書いてください' };
    if ([...text].length > ALLERGY_OTHER_MAX) return { ok: false, problem: `そのほかのアレルギーは${ALLERGY_OTHER_MAX}文字以内で書いてください` };
    const normalized = normalizeAllergen(text, options ?? []);
    if (normalized === ALLERGY_NONE) return { ok: false, problem: 'アレルギーがない場合は「なし」を選んでください' };
    list.push(!asOther && options?.includes(normalized) ? { kind: 'option', value: normalized } : { kind: 'other', value: text });
  }
  // 同じ食材を候補と「そのほか」の両方に入れても1つにする（お店へは同じ1件として届く）。
  const seen = new Set<string>();
  const unique = list.filter(item => {
    const key = normalizeAllergen(item.value, options ?? []);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (unique.length > ALLERGY_MAX_ITEMS) return { ok: false, problem: `アレルギーは${ALLERGY_MAX_ITEMS}個まで選べます` };
  return { ok: true, allergies: unique };
}

/** 送った選び方を、お店の候補を確かめられずに断られたか（古い画面・候補の変更）。 */
export function allergyRejected(error: unknown): boolean {
  const e = error as { status?: number; fields?: unknown; body?: { fields?: unknown } } | null;
  if (e?.status !== 400) return false;
  return [e.fields, e.body?.fields].some(fields => !!fields && typeof fields === 'object' && 'allergies' in fields);
}
