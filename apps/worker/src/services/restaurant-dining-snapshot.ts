/** 登録時の情報はoriginalに一度だけ残し、編集後の情報と時点を分ける。 */
export function refreshedDiningSnapshot(raw:string|null|undefined, next:{allergy_note:string|null;guest_count:number;course_id:string|null}) {
 let saved:Record<string,unknown>={};try{const parsed:unknown=JSON.parse(raw??'{}');if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))saved=parsed as Record<string,unknown>;}catch{/* 読めない旧値はそのまま履歴に残す */}
 const original=saved.original??(Object.keys(saved).length?{...saved}: {raw:raw??null});
 return JSON.stringify({...saved,original,allergy:next.allergy_note,guestCount:next.guest_count,courseId:next.course_id,currentCapturedAt:new Date().toISOString()});
}
