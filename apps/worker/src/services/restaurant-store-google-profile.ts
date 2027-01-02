import { restaurantReviewUrlError } from '@line-crm/shared';
import { v1LocationName,type GoogleProfile } from './google-business-profile.js';
import { PROFILE_FOR_CONNECTION_SQL } from './google-connection-primary.js';

/** 接続中の場所が1つに決まる時だけ、その店のGoogleの情報を返す。決まらない店の情報は推測しない。 */
export async function readStoreGoogleProfile(db:D1Database,storeId:string,accountId:string):Promise<GoogleProfile|null>{
 const connections=(await db.prepare(`SELECT c.id,c.location_name FROM rt_google_connections c JOIN rt_stores s ON s.id=c.store_id
   WHERE c.store_id=? AND s.line_account_id=? AND (c.line_account_id IS NULL OR c.line_account_id=s.line_account_id)
   AND c.status='connected' AND c.location_name IS NOT NULL ORDER BY c.sort_order,c.id`).bind(storeId,accountId).all<{id:string;location_name:string}>()).results;
 if(!connections.length||new Set(connections.map(row=>v1LocationName(row.location_name))).size!==1)return null;
 const cached=await db.prepare(`SELECT location_name,profile_json ${PROFILE_FOR_CONNECTION_SQL}`).bind(storeId,connections[0].id).first<{location_name:string;profile_json:string}>();
 if(cached?.location_name!==connections[0].location_name)return null;
 try{
  const profile=(JSON.parse(cached.profile_json) as {profile?:GoogleProfile}).profile;
  return profile?.name===v1LocationName(connections[0].location_name)?profile:null;
 }catch{return null;}
}
/** Googleが返した、口コミを書くページ。場所の番号からURLを組み立てず、返ってきた物だけを使う。 */
export async function readStoreReviewUrl(db:D1Database,storeId:string,accountId:string|null):Promise<string|null>{
 if(!accountId)return null;
 const url=(await readStoreGoogleProfile(db,storeId,accountId))?.reviewUri?.trim();
 return url&&!restaurantReviewUrlError(url)?url:null;
}
