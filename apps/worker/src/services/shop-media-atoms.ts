/** JSON葉をASCII参照語へ分割。4KBごとに1KBを重ね、256文字以下のキーの境界を保つ。 */
export function shopReferenceAtoms(expressions:string[]):string {
 const byte=(offset:number)=>`CAST(substr(l.bytes,p.pos${offset<0?offset:offset>0?'+'+offset:''},1) AS TEXT)`;
 const escapeAt=(offset:number)=>`CAST(substr(l.bytes,p.pos${offset<0?offset:offset>0?'+'+offset:''},3) AS TEXT) GLOB '%[0-9a-fA-F][0-9a-fA-F]'`;
 const hex=(offset:number)=>`(instr('0123456789abcdef',lower(${byte(offset)}))-1)`;
 return `WITH RECURSIVE
 texts(value) AS(SELECT DISTINCT CAST(leaf.value AS TEXT) FROM json_each(json_array(${expressions.join(',')})) v,json_tree(CASE WHEN json_valid(v.value) THEN v.value ELSE json_quote(v.value) END) leaf WHERE leaf.type='text'),
 sources(id,bytes) AS MATERIALIZED(SELECT row_number() OVER(),CAST(value AS BLOB) FROM texts WHERE length(value)<100 OR instr(lower(value),'media')>0 OR instr(value,'%')>0 OR value GLOB '*????????-????-????-????-????????????*'),
 chunks(id,pos,n) AS(SELECT id,1,length(bytes) FROM sources WHERE length(bytes)>0 UNION ALL SELECT id,pos+4096,n FROM chunks WHERE pos+4096<=n),
 leaves(id,bytes) AS MATERIALIZED(SELECT row_number() OVER(),substr(s.bytes,c.pos,5120) FROM chunks c JOIN sources s ON s.id=c.id),
 positions(id,pos,n) AS(SELECT id,1,length(bytes) FROM leaves WHERE length(bytes)>0 UNION ALL SELECT id,pos+1,n FROM positions WHERE pos<n),
 decoded(id,pos,ch) AS MATERIALIZED(SELECT p.id,p.pos,CASE WHEN(p.pos>1 AND ${escapeAt(-1)}) OR(p.pos>2 AND ${escapeAt(-2)}) THEN NULL WHEN ${escapeAt(0)} THEN lower(char(${hex(1)}*16+${hex(2)})) ELSE lower(${byte(0)}) END FROM positions p JOIN leaves l ON l.id=p.id),
 kinds(kind) AS(VALUES(0),(1)),
 grouped(id,kind,pos,ch,part) AS(SELECT id,kind,pos,ch,sum(CASE WHEN ch GLOB '[a-z0-9_./~-]' AND(kind=0 OR ch<>'/') THEN 0 ELSE 1 END) OVER(PARTITION BY id,kind ORDER BY pos) FROM decoded CROSS JOIN kinds WHERE ch IS NOT NULL),
 atoms(atom) AS(SELECT group_concat(ch,'') FROM(SELECT * FROM grouped WHERE ch GLOB '[a-z0-9_./~-]' AND(kind=0 OR ch<>'/') ORDER BY id,kind,pos) GROUP BY id,kind,part),
 paths(atom) AS(SELECT atom FROM atoms UNION SELECT rtrim(atom,'.') FROM atoms),
 occurrences(atom,pos) AS(SELECT atom,instr(atom,'media/') FROM paths WHERE instr(atom,'media/')>0 UNION ALL SELECT atom,pos+5+instr(substr(atom,pos+6),'media/') FROM occurrences WHERE instr(substr(atom,pos+6),'media/')>0)
 SELECT atom FROM paths WHERE atom<>'' UNION SELECT substr(atom,pos) FROM occurrences`;
}
