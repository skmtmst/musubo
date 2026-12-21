import { getHqMedia } from './hq-media-library.js';
import { checkMediaGate } from './file-scan.js';
import { getPinnedMediaObject } from './media-upload-storage.js';
import { abandonHqMedia, reserveHqMedia, reservationFence, HqMediaStorageError, rethrowHqMediaStorageError } from './hq-media-storage.js';
import { HqMediaMessageUrlError, hqMediaPreviewUrls, replaceHqMediaPreviewUrls, assertNoHqMediaPreview } from './hq-media-message-url.js';
import type { HqMediaRuntime } from './hq-media.js';

export type HqMediaMessageCommit = (statements:D1PreparedStatement[])=>Promise<D1Result[]>;
class PublicationRace extends HqMediaMessageUrlError {}
interface Publication {id:string;r2_key:string;state:string}

/** 失敗・同時保存でも1原本1コピー。過去の公開台帳があればそのキーを優先する。 */
async function publicationKey(tenantId:string,mediaId:string,sourceKey:string,ext:string) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([tenantId,mediaId,sourceKey])));
  const id=Array.from(new Uint8Array(bytes),value=>value.toString(16).padStart(2,'0')).join('');
  return {id:`hqp-${id}`,key:`hq-media-published/${id}.${ext}`};
}
async function publicationReservation(db:D1Database,tenantId:string,key:string,size:number):Promise<string> {
  const prior=await db.prepare('SELECT id,size_bytes FROM hq_media_storage_reservations WHERE tenant_id=? AND r2_key=?').bind(tenantId,key).first<{id:string;size_bytes:number}>();
  if(!prior)return reserveHqMedia(db,tenantId,key,size);
  if(prior.size_bytes!==size)throw new HqMediaMessageUrlError('公開用コピーの大きさを確認できません。統括の管理者へお問い合わせください');
  // PURGE_DEFERREDは期限後も容量に入る。既に数えた1件を延長して二重計上しない。
  const updated=await db.prepare(`UPDATE hq_media_storage_reservations SET expires_at=? WHERE id=? AND tenant_id=? AND r2_key=? AND size_bytes=? AND
    (last_error='PURGE_DEFERRED' OR julianday(expires_at)>julianday('now') OR EXISTS(SELECT 1 FROM hq_media_storage_usage q WHERE q.tenant_id=? AND q.usage_bytes+q.reserved_bytes+?<=q.limit_bytes))`)
    .bind(new Date(Date.now()+86400000).toISOString(),prior.id,tenantId,key,size,tenantId,size).run();
  if(!updated.meta.changes)throw new HqMediaStorageError();
  return prior.id;
}

/** 台帳と呼出元の本文を同一batchで保存する。R2の孤児は削除せず容量を保全する。 */
export async function withHqMediaMessagePublication<T,R>(db:D1Database,tenantId:string,input:T,runtime:HqMediaRuntime|undefined,
  save:(input:T,commit:HqMediaMessageCommit)=>Promise<R>, explicitRepublish=false):Promise<R> {
  const urls=hqMediaPreviewUrls(input);
  if(!urls.length)return save(input,ops=>db.batch(ops));
  if(!runtime)throw new HqMediaMessageUrlError();
  const base=new URL(runtime.publicBaseUrl).origin;
  for(let attempt=0;attempt<2;attempt++) {
    const statements:D1PreparedStatement[]=[], staged:{reservation:string;key:string}[]=[], replacements=new Map<string,string>(), receipts=new Map<string,Publication>(), sources=new Map<string,string>();
    let retry=false;
    try {
      for(const value of urls){
        let id:string;
        try {const url=new URL(value,base),match=/^\/api\/hq\/media\/([^/]+)\/content$/.exec(decodeURIComponent(url.pathname));
          if(url.origin!==base||url.username||url.password||url.search||url.hash||!match)throw new Error();id=match[1];
        }catch {throw new HqMediaMessageUrlError('この見本URLは公開できません。自分の統括の登録メディアから選び直してください');}
        const row=await getHqMedia(db,tenantId,id);
        if(!row||row.archived_at||row.deleted_at)throw new HqMediaMessageUrlError('公開できません。統括の所属と、ゴミ箱・アーカイブの状態を確認してください');
        let receipt=receipts.get(row.media_id)??await db.prepare('SELECT id,r2_key,state FROM hq_media_publications WHERE media_id=? AND tenant_id=?').bind(row.media_id,tenantId).first<Publication>();
        if(receipt?.state==='withdrawn'&&!explicitRepublish)throw new HqMediaMessageUrlError('公開取消済みの画像です。統括の登録メディアで明示的に再公開してください');
        if(!receipts.has(row.media_id)) {
          // 保存直前の取消・ゴミ箱移動も本文と同じtransactionで拒否する。
          statements.push(db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hq_media h JOIN media m ON m.id=h.media_id WHERE h.id=? AND h.tenant_id=? AND h.media_id=? AND m.r2_key=? AND h.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media_trash t WHERE t.hq_media_id=h.id)) THEN 'true' ELSE 'HQ_MEDIA_UNAVAILABLE' END)`).bind(id,tenantId,row.media_id,row.r2_key));
          if(receipt) {
            if(explicitRepublish)statements.push(db.prepare("UPDATE hq_media_publications SET state='active' WHERE id=? AND tenant_id=?").bind(receipt.id,tenantId));
            else statements.push(db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hq_media_publications WHERE id=? AND tenant_id=? AND state='active') THEN 'true' ELSE 'HQ_MEDIA_UNAVAILABLE' END)`).bind(receipt.id,tenantId));
          } else {
            const gate=await checkMediaGate(db,runtime.bucket,{id:row.media_id,lineAccountId:null,r2Key:row.r2_key,filename:row.filename,mimeType:row.mime_type,sizeBytes:row.size_bytes,width:row.width,height:row.height});
            if(!gate.allowed)throw new HqMediaMessageUrlError(`公開できません。${gate.message}`);
            const object=await getPinnedMediaObject(runtime.bucket,row.r2_key,gate.etag, {kind:'deliver',db:db});
            if(!object)throw new HqMediaMessageUrlError('公開する原本を確認できません。画像を選び直してください');
            const bytes=new Uint8Array(await object.arrayBuffer()),ext=row.mime_type==='image/png'?'png':row.mime_type==='image/webp'?'webp':row.mime_type==='video/mp4'?'mp4':'jpg';
            const {id:publicationId,key}=await publicationKey(tenantId,row.media_id,row.r2_key,ext);
            const reservation=await publicationReservation(db,tenantId,key,bytes.byteLength);staged.push({reservation,key});
            await runtime.bucket.put(key,bytes,{httpMetadata:{contentType:row.mime_type},onlyIf:{etagDoesNotMatch:'*'}});
            statements.push(reservationFence(db,reservation),db.prepare('INSERT INTO hq_media_publications(id,tenant_id,media_id,r2_key,source_key,size_bytes) VALUES(?,?,?,?,?,?)').bind(publicationId,tenantId,row.media_id,key,row.r2_key,bytes.byteLength),db.prepare('DELETE FROM hq_media_storage_reservations WHERE id=?').bind(reservation));
            receipt={id:publicationId,r2_key:key,state:'active'};
          }
          receipts.set(row.media_id,receipt);sources.set(row.media_id,row.r2_key);
        }
        replacements.set(value,`${base}/images/${receipts.get(row.media_id)!.r2_key}`);
      }
      const normalized=replaceHqMediaPreviewUrls(input,replacements);assertNoHqMediaPreview(normalized);
      return await save(normalized,async ops=>{
        try {const result=await db.batch([...statements,...ops]);return result.slice(statements.length);}
        catch(error) {
          if(String(error).includes('UNIQUE constraint failed: hq_media_publications.media_id'))throw new PublicationRace();
          for(const mediaId of receipts.keys()) {
            const current=await db.prepare(`SELECT h.archived_at,m.r2_key,p.state,(SELECT deleted_at FROM hq_media_trash WHERE hq_media_id=h.id) AS deleted_at FROM hq_media h JOIN media m ON m.id=h.media_id LEFT JOIN hq_media_publications p ON p.media_id=h.media_id AND p.tenant_id=h.tenant_id WHERE h.media_id=? AND h.tenant_id=?`).bind(mediaId,tenantId).first<{archived_at:string|null;deleted_at:string|null;state:string|null;r2_key:string}>();
            if(!current||current.archived_at||current.deleted_at||current.r2_key!==sources.get(mediaId)||current.state==='withdrawn'&&!explicitRepublish)throw new HqMediaMessageUrlError('公開状態が変わりました。ゴミ箱・取消状態を確認してください');
          }
          rethrowHqMediaStorageError(error);
        }
      });
    }catch(error){
      // 同時公開の勝者がいれば、同じ公開コピーを使って保存全体をやり直す。
      const winner=attempt===0&&error instanceof HqMediaStorageError&&error.code==='HQ_MEDIA_RESERVATION_EXPIRED'&&await db.prepare("SELECT 1 FROM hq_media_publications WHERE tenant_id=? AND state='active' AND r2_key IN(SELECT value FROM json_each(?))").bind(tenantId,JSON.stringify(staged.map(item=>item.key))).first();
      if(attempt===0&&(error instanceof PublicationRace||winner))retry=true;
      else if(error instanceof HqMediaMessageUrlError)throw error;
      else if(error instanceof HqMediaStorageError&&!explicitRepublish)throw new HqMediaMessageUrlError(`公開できません。${error.message}`);
      else throw error;
    }finally{for(const item of staged)await abandonHqMedia(db,runtime.bucket,item.reservation,item.key);}
    if(!retry)break;
  }
  throw new HqMediaMessageUrlError('公開を確認できません。もう一度保存してください');
}
