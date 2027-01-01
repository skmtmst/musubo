import { readWorkerEnvKey } from './webhooks-secrets.js';
/** 用途と会社を分離し、個人を含む元の値を保存しない。 */
export async function customerDeletionDigest(purpose: 'conversion-key' | 'order-number', tenantId: string, value: string): Promise<string> {
 const secret=await readWorkerEnvKey('CUSTOMER_DELETION_HMAC_SECRET');
 if(!secret || new TextEncoder().encode(secret).length<32) throw new Error('customer_deletion_hmac_secret_missing');
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const hash=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify([purpose,tenantId,value])));
 return `deleted:${Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')}`;
}
