/** SQLの照合と同じく、日本語・JSON escape・percent表記・重複media/を扱う。 */
export function shopPublicationTokens(input:unknown):string[]{
 const result=new Set<string>(),seen=new Set<object>();
 const text=(value:string)=>{
  let parsed:unknown;try{parsed=JSON.parse(value);}catch{}
  if(parsed!==undefined && typeof parsed!=='string'){visit(parsed);return;}
  if(typeof parsed==='string'&&parsed!==value){text(parsed);return;}
  const decoded=value.replace(/%([0-9a-f]{2})/gi,(_,hex:string)=>String.fromCharCode(parseInt(hex,16))).toLowerCase();
  for(const match of decoded.matchAll(/[a-z0-9_./~-]+/g)){
   const atom=match[0];result.add(atom);result.add(atom.replace(/\.+$/,''));
   for(const segment of atom.split('/'))if(segment)result.add(segment);
   for(let at=atom.indexOf('media/');at>=0;at=atom.indexOf('media/',at+6)){
    result.add(atom.slice(at));result.add(atom.slice(at).replace(/\.+$/,''));
   }
  }
 };
 const visit=(value:unknown)=>{if(typeof value==='string')text(value);else if(value&&typeof value==='object'&&!seen.has(value)){seen.add(value);for(const child of Object.values(value))visit(child);}};
 visit(input);return [...result].filter(x=>x.startsWith('media/')||/^[a-z0-9_-]{1,100}$/.test(x));
}
/** 公開記録と封鎖検査を同一transactionにし、送信をその後に行う。 */
export async function publishShopMediaTokens(db:D1Database,input:unknown){
 const tokens=shopPublicationTokens(input);
 if(!tokens.length)return;
 const json=JSON.stringify(tokens);
 await db.batch([
  db.prepare("INSERT INTO shop_media_cleanup_checks(job_id,lease_token,code) SELECT 'outbound','outbound','DELETED_REFERENCE' WHERE EXISTS(SELECT 1 FROM shop_media_deleted_tokens WHERE token IN(SELECT value FROM json_each(?)))").bind(json),
  db.prepare(`UPDATE shop_media_publication_history SET state='published',observed_at=? WHERE version_id IN(
   SELECT t.version_id FROM shop_media_reference_tokens t JOIN shop_media_publication_history h ON h.version_id=t.version_id
   WHERE t.token IN(SELECT value FROM json_each(?)) AND(t.kind<>'media' OR EXISTS(SELECT 1 FROM media m WHERE m.id=h.media_id AND m.r2_key=h.r2_key)))`).bind(new Date().toISOString(),json),
 ]);
}
