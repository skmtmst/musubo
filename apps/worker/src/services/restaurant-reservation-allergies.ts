import { classifyAllergy, allergenOverlap, diningSnapshot, DEFAULT_ALLERGY_OPTIONS, restaurantReservationAllergyLabels, restaurantReservationAllergiesNeedOptions, validateRestaurantReservationAllergies, type RestaurantReservationAllergy, type RestaurantReservationAllergyRejection } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { accountAllergyOptions } from './allergy-options.js';

/**
 * 予約のアレルギーを確かめる（全部の入口が通る）。候補として選んだ物が無い時（全部「そのほか」・単独の「なし」）は、
 * 候補の設定を読まずに確かめる。候補の設定が読めない時は「候補を確かめられない」で断り、読めないことを記録に残す。
 */
export async function validateReservationAllergies(db: D1Database, storeId: string, input: unknown, existingOptions: readonly string[] = [], legacyOther?: string, existingOthers: readonly string[] = []): Promise<{ ok: true; values: RestaurantReservationAllergy[] } | RestaurantReservationAllergyRejection> {
  if (!restaurantReservationAllergiesNeedOptions(input)) return validateRestaurantReservationAllergies(input, existingOptions, legacyOther, existingOthers);
  let options: string[];
  try {
    const store = await db.prepare('SELECT line_account_id FROM rt_stores WHERE id = ?').bind(storeId).first<{line_account_id: string | null}>();
    options = store?.line_account_id ? (await accountAllergyOptions(db, store.line_account_id)).options : store ? [...DEFAULT_ALLERGY_OPTIONS] : [];
  } catch {
    logger.warn('restaurant_reservation.allergy_options_unavailable');
    return { ok: false, reason: 'option_unavailable', message: 'お店のアレルギーの選択肢を確かめられませんでした' };
  }
  return validateRestaurantReservationAllergies(input, [...options, ...existingOptions], legacyOther, existingOthers);
}

function allergyProjection(row: { allergies_json?: unknown; allergy_note?: unknown }) {
  if (typeof row.allergies_json === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.allergies_json);
      if (Array.isArray(parsed) && parsed.every(value => value && typeof value === 'object' && (value.kind === 'option' || value.kind === 'other') && typeof value.value === 'string')) {
        const allergies = parsed as RestaurantReservationAllergy[];
        return { allergies, allergy_note: restaurantReservationAllergyLabels(allergies).join('、') || null };
      }
    } catch { /* 保存済みの旧値を使う */ }
  }
  return { allergies: null, allergy_note: typeof row.allergy_note === 'string' ? row.allergy_note : null };
}

export function reservationAllergyProjection(row:{allergies_json?:unknown;allergy_note?:unknown;dining_snapshot_json?:unknown}) {
 const projected=allergyProjection(row),dining=diningSnapshot(row.dining_snapshot_json);
 const value=projected.allergies?.length?projected.allergies:classifyAllergy(projected.allergy_note).state!=='unset'?projected.allergy_note:dining?.allergyValues??dining?.allergy;
 return {...projected,allergyState:classifyAllergy(value).state,allergenOverlap:allergenOverlap(value,dining?.courseAllergens)};
}
export async function reservationDiningDetails(db:D1Database,id:string){
 const row=await db.prepare('SELECT allergies_json,allergy_note,dining_snapshot_json FROM rt_reservations WHERE id=?').bind(id).first<{allergies_json:string|null;allergy_note:string|null;dining_snapshot_json:string|null}>();
 if(!row)return {};
 return {...reservationAllergyProjection(row),dining:diningSnapshot(row.dining_snapshot_json)};
}
