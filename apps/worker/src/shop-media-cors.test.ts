import {expect,it,vi} from 'vitest';
import type {Env} from './worker-env.js';
vi.mock('./middleware/rate-limit.js',()=>({
 rateLimitMiddleware:async(c:any)=>{
  try{
   if(c.req.header('X-Fixture-Outbound'))await fetch('https://outbound.fixture.test/send',{method:'POST',body:JSON.stringify({image:'media/account/final/deleted.png'})});
   else await c.env.DB.prepare('fixture').run();
  }catch{return c.json({success:true});}
  return c.json({success:true});
 },
 authenticatedRateLimitMiddleware:(_c:unknown,next:()=>Promise<void>)=>next(),
}));
import {app} from './index.js';
it.each([['SHOP_MEDIA_DELETING','別のファイル',false],['SHOP_MEDIA_DELETED_REFERENCE','選び直してください',false],['SHOP_MEDIA_DELETED_REFERENCE','選び直してください',true]] as const)('別オリジンへ%sの理由・request ID・CORSを返す（送信出口=%s）',async(code,message,outbound)=>{
 const DB={prepare:()=>({bind(){return this;},run:async()=>{throw new Error(code);}}),batch:async()=>{throw new Error(code);}};
 const env={DB,ADMIN_ORIGIN:'https://admin.fixture.test'} as unknown as Env['Bindings'];
 const res=await app.request('https://api.fixture.test/api/media/fixture',{method:'PATCH',headers:{Origin:env.ADMIN_ORIGIN!,...(outbound?{'X-Fixture-Outbound':'1'}:{})}},env);
 expect(res.status).toBe(409);
 expect(res.headers.get('Access-Control-Allow-Origin')).toBe(env.ADMIN_ORIGIN);
 expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
 expect(res.headers.get('Access-Control-Expose-Headers')).toContain('X-Request-ID');
 expect(res.headers.get('X-Request-ID')).toBeTruthy();
 expect(await res.json()).toMatchObject({success:false,error:{code,message:expect.stringContaining(message)}});
});
