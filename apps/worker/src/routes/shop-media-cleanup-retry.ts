import {ShopMediaHold} from '../services/shop-media-coverage.js';
import {Hono} from 'hono';
import type {Env} from '../worker-env.js';
import {requireRole} from '../middleware/role-guard.js';
import {canAccessAllLineAccounts} from '../services/account-access.js';
import {retryShopMediaCleanup} from '../services/shop-media-retry.js';
export const shopMediaCleanupRetry=new Hono<Env>();
shopMediaCleanupRetry.post('/api/media-cleanup/:id/retry',requireRole('owner','admin'),async c=>{
 const account=c.req.query('accountId');
 if(!account)return c.json({success:false,code:'ACCOUNT_ID_REQUIRED',error:'店を選んでください'},400);
 if(!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[account]))return c.json({success:false,error:'Not found'},404);
 let accepted:boolean;
 try{accepted=await retryShopMediaCleanup(c.env.DB,c.req.param('id'),account);}
 catch(error){if(error instanceof ShopMediaHold)return c.json({success:false,code:error.code,error:'削除の安全確認が必要です。構成を確認してから再開してください。'},409);throw error;}
 return accepted?c.json({success:true,data:{state:'retry_scheduled'}}):c.json({success:false,code:'SHOP_MEDIA_RETRY_CONFLICT',error:'再開できる状態ではありません。最新の状態を読み直してください。'},409);
});
