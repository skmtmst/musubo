/** 支払いを伴った予約の終了後は、同じ予約IDで席を取り直さない。SQLガードでも同じ条件を守る。 */
type Slot={status:string;table_id:string|null;guest_count:number;starts_at:string;ends_at:string;course_id:string|null};
export async function restaurantPaymentReservationConflict(db:D1Database,current:Slot&{id:string;store_id:string},next:Slot):Promise<boolean>{
 const p=await db.prepare(`SELECT status FROM restaurant_reservation_payments WHERE store_id=? AND (reservation_id=? OR (reservation_id IS NULL AND reservation_id_history=?))`).bind(current.store_id,current.id,current.id).first<{status:string}>();
 if(!p)return false;
 if(next.status==='pending'&&(current.status!=='pending'||!['unpaid','pending'].includes(p.status)))return true;
 const keys:Array<keyof Slot>=['status','table_id','guest_count','starts_at','ends_at','course_id'];
 return ['expired','cancelled','refunded','retained'].includes(p.status)&&keys.some(key=>next[key]!==current[key]);
}
