import { normalizeAllergen, allergenOverlap, classifyAllergy } from './allergy-state.js';
export type RestaurantReservationAllergy =
  | { kind: 'option'; value: string }
  | { kind: 'other'; value: string };

export function validateRestaurantReservationAllergies(raw: unknown, options: readonly string[], legacyOther?: string, existingOthers: readonly string[] = []):
  { ok: true; values: RestaurantReservationAllergy[] } | { ok: false } {
  if (!Array.isArray(raw) || raw.length > 32) return { ok: false };
  const values: RestaurantReservationAllergy[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false };
    const { kind, value } = item as Record<string, unknown>;
    if ((kind !== 'option' && kind !== 'other') || typeof value !== 'string') return { ok: false };
    const clean = normalizeAllergen(value, options);
    if (!clean || (clean.length > 100 && !(kind === 'other' && (clean === legacyOther || existingOthers.includes(clean)))) || (kind === 'option' && clean !== 'なし' && !options.map(option=>normalizeAllergen(option)).includes(clean))) return { ok: false };
    const key = JSON.stringify([kind, clean]);
    if (seen.has(key)) return { ok: false };
    seen.add(key);
    if (!values.some(item=>item.value===clean || allergenOverlap([item.value],[clean]).length>0)) values.push({ kind, value: clean });
  }
  return { ok: true, values };
}

export function restaurantReservationAllergyLabels(values: readonly RestaurantReservationAllergy[]): string[] {
  return values.map(({ kind, value }) => normalizeAllergen(value) === 'なし' ? 'なし' : kind === 'other' ? `その他：${value}` : value);
}

const isNone = (item: RestaurantReservationAllergy) => normalizeAllergen(item.value) === 'なし';
const allergyKey = (item: RestaurantReservationAllergy) => JSON.stringify([item.kind, item.value]);

/**
 * 選び直した後の形。管理画面とお客さまの画面で同じ決まりにする。
 * 「なし」を新しく選んだら「なし」だけ、ほかを選んだら「なし」を外す。同じ物は1つにする。
 */
export function pickRestaurantReservationAllergies(previous: readonly RestaurantReservationAllergy[], next: readonly RestaurantReservationAllergy[]): RestaurantReservationAllergy[] {
  const addedNone = next.some(isNone) && !previous.some(isNone);
  const picked = addedNone ? [{ kind: 'option' as const, value: 'なし' }] : next.filter(item => !isNone(item) || next.length === 1);
  return [...new Map(picked.map(item => [allergyKey(item), item])).values()];
}

export type RestaurantReservationAllergyAnswer = { state: 'unset' | 'none' | 'present'; text: string | null };
/**
 * お客さまの予約の答えだけを見せる（友だち情報の値で埋めない）。
 * 答えていない時は unset・text は null。「なし」とは見せない。前に文字で入った答えは、そのまま見せる。
 */
export function restaurantReservationAllergyAnswer(booking: { allergies?: readonly RestaurantReservationAllergy[] | null; allergyNote?: string | null }): RestaurantReservationAllergyAnswer {
  if (booking.allergies?.length) {
    const state = classifyAllergy(booking.allergies).state;
    if (state === 'none') return { state, text: 'なし' };
    if (state === 'present') return { state, text: restaurantReservationAllergyLabels(booking.allergies.filter(item => !isNone(item))).join('、') };
  }
  const note = booking.allergyNote?.trim();
  if (!note) return { state: 'unset', text: null };
  const state = classifyAllergy(note).state;
  return { state: state === 'unset' ? 'present' : state, text: state === 'none' ? 'なし' : note };
}
