import { expect, it } from 'vitest';
import { customerDeletionDigest } from '@line-crm/db';
it('匿名照合値は用途と会社を分離して決定的に作る',async()=>{
 const first=await customerDeletionDigest('conversion-key','tenant-a','synthetic-order');
 expect(await customerDeletionDigest('conversion-key','tenant-a','synthetic-order')).toBe(first);
 expect(await customerDeletionDigest('conversion-key','tenant-b','synthetic-order')).not.toBe(first);
 expect(await customerDeletionDigest('order-number','tenant-a','synthetic-order')).not.toBe(first);
 expect(first).toMatch(/^deleted:[a-f0-9]{64}$/);expect(first).not.toContain('synthetic-order');
});
it('秘密値が未設定なら匿名照合を失敗させる',async()=>{
 const {env}=await import('cloudflare:workers');
 const bindings=env as unknown as {CUSTOMER_DELETION_HMAC_SECRET?:string};
 delete bindings.CUSTOMER_DELETION_HMAC_SECRET;
 try{await expect(customerDeletionDigest('conversion-key','tenant-a','synthetic-order')).rejects.toThrow('customer_deletion_hmac_secret_missing');}
 finally{bindings.CUSTOMER_DELETION_HMAC_SECRET='test-only-hmac-secret-not-for-deployment-0001';}
});
