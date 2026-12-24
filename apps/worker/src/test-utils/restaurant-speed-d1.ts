import { Miniflare } from 'miniflare';
import type { SqliteD1 } from './d1-sqlite.js';

/** 計測専用。SQLiteで用意した見本だけを、使い捨てのworkerd D1へ複製する。 */
export async function localRestaurantD1(fixture: SqliteD1, options?:{bulkRows?:boolean}) {
  const runtime = new Miniflare({modules:true,script:'export default {fetch(){return new Response("local benchmark")}}',
    compatibilityDate:'2026-03-17',d1Databases:['DB'],d1Persist:false});
  try {
    const native = await runtime.getD1Database('DB');
    const objects = fixture.raw.prepare(`SELECT type,name,sql FROM sqlite_master
      WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid`).all() as Array<{type:string;name:string;sql:string}>;
    const order:Record<string,number>={table:0,index:1,view:2};
    const schema=objects.filter(row=>row.type!=='trigger').sort((a,b)=>order[a.type]-order[b.type]);
    for(let start=0;start<schema.length;start+=50)await native.batch(schema.slice(start,start+50).map(row=>native.prepare(row.sql)));
    const data=[];
    for(const table of objects.filter(row=>row.type==='table')) {
      const rows=fixture.raw.prepare(`SELECT * FROM "${table.name}"`).all() as Array<Record<string,unknown>>;
      // 表ごとに一度だけ読む。大きな計測用fixtureでも準備の走査を増やさない。
      const writable=new Set((fixture.raw.prepare(`PRAGMA table_xinfo("${table.name}")`).all() as Array<{name:string;hidden:number}>).filter(column=>column.hidden===0).map(column=>column.name));
      if(options?.bulkRows && rows.length && !rows.some(row=>Object.values(row).some(value=>value instanceof Uint8Array))) {
        const columns=Object.keys(rows[0]).filter(column=>writable.has(column));
        for(let offset=0;offset<rows.length;offset+=250)data.push(native.prepare(`INSERT INTO "${table.name}" (${columns.map(column=>`"${column}"`).join(',')}) SELECT ${columns.map(column=>`json_extract(value,'$.${column}')`).join(',')} FROM json_each(?)`).bind(JSON.stringify(rows.slice(offset,offset+250))));
        continue;
      }
      for(const row of rows) {
        const columns=Object.keys(row).filter(column=>writable.has(column));
        data.push(native.prepare(`INSERT INTO "${table.name}" (${columns.map(column=>`"${column}"`).join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).bind(...columns.map(column=>row[column])));
      }
    }
    await native.batch([native.prepare('PRAGMA defer_foreign_keys=ON'),...data]);
    const triggers=objects.filter(row=>row.type==='trigger');
    for(let start=0;start<triggers.length;start+=50)await native.batch(triggers.slice(start,start+50).map(row=>native.prepare(row.sql)));
    return {runtime,db:{prepare:native.prepare.bind(native),batch:native.batch.bind(native),exec:native.exec.bind(native)} as unknown as D1Database};
  } catch(error) {await runtime.dispose();throw error;}
}
