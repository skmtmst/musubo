import { allergyProjection } from './restaurant-reservation-allergies.js';
import type { CustomerAllergyAnswer } from '@line-crm/shared';

/** 保存済みの予約の答えを、品目ごとに控える。文字だけの古い予約は、その文のまま。 */
export function allergyAnswerOf(row: { allergies_json?: unknown; allergy_note: string | null }): CustomerAllergyAnswer {
 const allergies = allergyProjection(row).allergies;
 return allergies?.length ? allergies.map(item => item.value) : row.allergy_note;
}

/** アレルギーを変えた人。お店なら変える前の答えを、お客さまなら今回の答えを渡す。 */
export type AllergyAnswerChange = { by: 'store'; before: CustomerAllergyAnswer } | { by: 'customer'; said: CustomerAllergyAnswer };

/** お店が書き換える前の、お客さまの答え。お店の最初の変更で一度だけ残し、後はお客さまが答え直した時だけ変える。 */
function customerAnswerOf(saved: Record<string, unknown>, change: AllergyAnswerChange | null): { customerAnswer?: unknown } {
 if ('customerAnswer' in saved) return { customerAnswer: change?.by === 'customer' ? change.said : saved.customerAnswer };
 return change?.by === 'store' ? { customerAnswer: change.before } : {};
}

/** 登録時の情報はoriginalに一度だけ残し、編集後の情報と時点を分ける。 */
export function refreshedDiningSnapshot(raw:string|null|undefined, next:{allergy_note:string|null;guest_count:number;course_id:string|null}, change:AllergyAnswerChange|null=null) {
 let saved:Record<string,unknown>={};try{const parsed:unknown=JSON.parse(raw??'{}');if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))saved=parsed as Record<string,unknown>;}catch{/* 読めない旧値はそのまま履歴に残す */}
 const original=saved.original??(Object.keys(saved).length?{...saved}: {raw:raw??null});
 return JSON.stringify({...saved,original,allergy:change?next.allergy_note:next.allergy_note??saved.allergy??null,...customerAnswerOf(saved,change),guestCount:next.guest_count,courseId:next.course_id,currentCapturedAt:new Date().toISOString()});
}
