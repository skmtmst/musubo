import {referenceSchema,referenceFenceColumns,referenceFenceName} from './hq-media-reference-plan.js';
import {HqMediaError} from './hq-media-errors.js';
const unverified=()=>new HqMediaError('USAGE_UNVERIFIED',409,'使用先を確認できないため保留しました');
export const referenceColumns=Object.entries(referenceSchema).flatMap(([table,columns])=>columns.map(column=>({table,column})));
/** 計画が使う列だけを確認する。無関係な新表・新列を制約しない。 */
export async function assertReferenceCoverage(db:D1Database):Promise<void>{
 try{
 const names=Object.entries(referenceFenceColumns).flatMap(([table,cols])=>['insert','update'].map(op=>referenceFenceName(table,cols,op as 'insert'|'update')));
 const guards=await db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN(${names.map(()=>'?').join(',')})`).bind(...names).all<{name:string}>();
 if(guards.results.length!==names.length)throw unverified();
 await db.batch(Object.entries(referenceSchema).map(([table,columns])=>db.prepare(`SELECT ${columns.map(c=>`"${table}"."${c}"`).join(',')} FROM "${table}" LIMIT 0`)));}
 catch{throw unverified();}
}
