/** JSON葉を取り出し、存在する%xxだけを復号する。文字数ごとの再帰は作らない。 */
export function shopDecodedTexts(expressions:string[]):string {
 const hex=Array.from({length:128},(_,n)=>n).filter(n=>n!==37).concat(37).map(n=>`('${n.toString(16).padStart(2,'0')}',${n})`).join(',');
 return `WITH RECURSIVE
 texts(id,value) AS MATERIALIZED(SELECT row_number() OVER(),lower(CAST(leaf.value AS TEXT)) FROM json_each(json_array(${expressions.join(',')})) v,json_tree(CASE WHEN json_valid(v.value) THEN v.value ELSE json_quote(v.value) END) leaf WHERE leaf.type='text'),
 hex(code,n) AS(VALUES${hex}),
 codes(id,ord,code,n) AS MATERIALIZED(SELECT t.id,row_number() OVER(PARTITION BY t.id ORDER BY CASE WHEN n=37 THEN 256 ELSE n END),code,n FROM texts t CROSS JOIN hex WHERE t.value GLOB '*%[0-9a-f][0-9a-f]*' AND instr(t.value,'%'||code)>0),
 decoded(id,ord,value) AS(SELECT id,0,value FROM texts UNION ALL SELECT d.id,c.ord,replace(d.value,'%'||c.code,char(c.n)) FROM decoded d JOIN codes c ON c.id=d.id AND c.ord=d.ord+1)
 SELECT lower(value) AS value FROM decoded d WHERE NOT EXISTS(SELECT 1 FROM codes c WHERE c.id=d.id AND c.ord=d.ord+1)`;
}
