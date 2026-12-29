import textColumns from '../src/personal-data-text-columns.json';
/** 全表の文字列列を調べる。入力値・一致した本文は返さず、列名と件数だけを返す。 */
export async function inspectPersonalDataMarkers(db:D1Database,markers:string[],offset=0) {
  if(!markers.length||markers.length>10||markers.some(m=>!m||m.length>200))throw new Error('invalid_markers');
  const columns=Object.entries(textColumns).flatMap(([table,cols])=>cols.map(column=>({table,column})));
  const matches=[];
  for(const {table,column} of columns.slice(offset,offset+40)){
    const row=await db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE EXISTS
      (SELECT 1 FROM json_each(?) marker WHERE instr(CAST("${column}" AS TEXT),marker.value)>0)`)
      .bind(JSON.stringify(markers)).first<{n:number}>();
    if(row?.n)matches.push({table,column,count:row.n});
  }
  return {matches,checked:Math.min(40,columns.length-offset),nextOffset:offset+40<columns.length?offset+40:null};
}
