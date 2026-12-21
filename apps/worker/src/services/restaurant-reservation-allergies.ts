import { classifyAllergy, allergenOverlap, diningSnapshot, DEFAULT_ALLERGY_OPTIONS, restaurantReservationAllergyLabels, validateRestaurantReservationAllergies, type RestaurantReservationAllergy } from '@line-crm/shared';
import { accountAllergyOptions } from './allergy-options.js';

export async function validateReservationAllergies(db: D1Database, storeId: string, input: unknown, existingOptions: readonly string[] = [], legacyOther?: string, existingOthers: readonly string[] = []) {
  const store = await db.prepare('SELECT line_account_id FROM rt_stores WHERE id = ?').bind(storeId).first<{line_account_id: string | null}>();
  const options = store?.line_account_id ? (await accountAllergyOptions(db, store.line_account_id)).options : store ? [...DEFAULT_ALLERGY_OPTIONS] : [];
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
