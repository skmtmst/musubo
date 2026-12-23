import {stampCasGuard} from './visit-stamp-members.js';
/** 分割取消・復元の合計が元の配分を超えない。本人のCASと同じ取引で評価する。 */
export function stampAllocationGuard(db:D1Database,originalId:string,amount:number,kind:'reverse'|'restore'){
 const positive=kind==='reverse';
 const original='COALESCE(original.source_delta,original.delta)',applied='COALESCE(applied.source_delta,applied.delta)';
 return stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_issue_allocations original WHERE id=? AND ${original}${positive?'>':'<'}0
 AND ${positive?original:'-'+original}>=?+COALESCE((SELECT SUM(${positive?'-'+applied:applied}) FROM visit_stamp_issue_allocations applied WHERE applied.original_allocation_id=original.id AND applied.kind=?),0))`,[originalId,amount,kind]);
}
