import { allergyProjection } from './restaurant-reservation-allergies.js';
import { allergyAnswerCovered, classifyAllergy, customerAllergyAnswerItems, reservationAllergyOrigin, type CustomerAllergyAnswer, type ReservationAllergyOrigin } from '@line-crm/shared';

/** 変える前の予約。控えを通らない変更が入っていないかも、この今の値で確かめる。 */
type AllergyRow = { allergies_json?: unknown; allergy_note: string | null; line_uid?: string | null };

/** 保存済みの予約の答えを、品目ごとに控える。文字だけの古い予約は、その文のまま。 */
function allergyAnswerOf(row: AllergyRow): CustomerAllergyAnswer {
 const allergies = allergyProjection(row).allergies;
 return allergies?.length ? allergies.map(item => item.value) : row.allergy_note;
}

/** アレルギーを決めた人。値が変わったかではなく、だれが答えたかで渡す。said はお客さまが今回送った答え。 */
export type AllergyAnswerChange = { by: 'store'; row: AllergyRow } | { by: 'customer'; row: AllergyRow; next: AllergyRow; said: CustomerAllergyAnswer };

/** お客さまの答えの控え。お店の変更では動かさず、お客さまが答えた時だけ更新する。 */
function originAfter(saved: Record<string, unknown>, change: AllergyAnswerChange): ReservationAllergyOrigin {
 const origin = reservationAllergyOrigin(saved, change.row);
 const before = 'customerAnswer' in origin ? origin.customerAnswer ?? null : allergyAnswerOf(change.row);
 if (change.by === 'store') return origin.customerAnswerUnknown ? origin : { customerAnswer: before };
 // 答えは今ある物に足されるので、前にお客さまが答えて今も残っている品目も、お客さまの答えのまま。
 const next = allergyAnswerOf(change.next), current = typeof next === 'string' ? [next] : next ?? [];
 const said = customerAllergyAnswerItems(change.said, current);
 if (origin.customerAnswerUnknown) return current.every(value => allergyAnswerCovered(value, said)) ? { customerAnswer: change.said } : origin;
 // 1つの文で残る答えは、今の品目と対応しなくても、消えたとは言えないので原文のまま残す。
 const isText = (value: string) => typeof before === 'string' || /[、,，]/.test(value);
 const kept = customerAllergyAnswerItems(before, current).filter(value => classifyAllergy(value).state === 'present' && !allergyAnswerCovered(value, said) && (allergyAnswerCovered(value, current) || isText(value)));
 return { customerAnswer: kept.length || said.length > 1 ? [...kept, ...said] : change.said };
}

/** 登録時の情報はoriginalに一度だけ残し、編集後の情報と時点を分ける。 */
export function refreshedDiningSnapshot(raw:string|null|undefined, next:{allergy_note:string|null;guest_count:number;course_id:string|null}, change:AllergyAnswerChange|null=null) {
 let saved:Record<string,unknown>={};try{const parsed:unknown=JSON.parse(raw??'{}');if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))saved=parsed as Record<string,unknown>;}catch{/* 読めない旧値はそのまま履歴に残す */}
 const original=saved.original??(Object.keys(saved).length?{...saved}: {raw:raw??null});
 const {customerAnswer,customerAnswerUnknown,...rest}=saved;
 const origin=change?originAfter(saved,change):{...(customerAnswer===undefined?{}:{customerAnswer}),...(customerAnswerUnknown===undefined?{}:{customerAnswerUnknown})};
 return JSON.stringify({...rest,original,allergy:change?next.allergy_note:next.allergy_note??saved.allergy??null,...origin,guestCount:next.guest_count,courseId:next.course_id,currentCapturedAt:new Date().toISOString()});
}
