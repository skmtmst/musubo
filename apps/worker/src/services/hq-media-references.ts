import {HqMediaError} from './hq-media-errors.js';
import schema from './hq-media-reference-schema.json';

type ReferenceSchema=Record<string,Array<[string,string]>>;
const inventory=schema as unknown as ReferenceSchema;
export const referenceColumns=Object.entries(inventory).flatMap(([table,columns])=>columns.map(([column])=>({table,column})));
const unverified=()=>new HqMediaError('USAGE_UNVERIFIED',409,'使用先を確認できないため、削除を保留しました');

/** 実DBにも未知の表や列があれば停止する。生成物の更新忘れを未使用と解釈しない。 */
export async function assertReferenceCoverage(db:D1Database,expected:ReferenceSchema=inventory):Promise<void>{
  const rows=await db.prepare(`SELECT m.name AS table_name,p.name AS column_name,p.type AS column_type
    FROM sqlite_master m JOIN pragma_table_xinfo(m.name) p WHERE m.type='table'
    AND m.name NOT LIKE 'sqlite_%' AND substr(m.name,1,4)<>'_cf_' AND m.name<>'d1_migrations'
    ORDER BY m.name,p.cid`).all<{table_name:string;column_name:string;column_type:string}>();
  const actual:ReferenceSchema={};
  for(const row of rows.results)(actual[row.table_name]??=[]).push([row.column_name,row.column_type]);
  const ordered=(value:ReferenceSchema)=>JSON.stringify(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));
  if(ordered(actual)!==ordered(expected))throw unverified();
}
