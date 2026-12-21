import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Miniflare } from 'miniflare';
import { redirectWorker } from '../test-utils/workerd-redirect.js';
let worker: Miniflare;
beforeAll(async()=>{
  worker=await redirectWorker(`
    import { verifyAdPlatformReadAccess } from './services/ad-cost-import.ts';
    import { exchangeStripeConnectCode } from './features/booking/booking-stripe-connect.ts';
    import { sendWebPush } from './services/web-push.ts';
    export default {async fetch(request){
      const url=new URL(request.url);const token=url.searchParams.has('redirect')?'redirect':'good';
      try{
        if(url.pathname==='/ads') await verifyAdPlatformReadAccess({name:'meta',config:JSON.stringify({ad_account_id:'fixture',access_token:token,pixel_id:'fixture'})});
        else if(url.pathname==='/push') {
          const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
          const receiver=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
          const vapid=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
          const jwk=await crypto.subtle.exportKey('jwk',vapid.privateKey);
          const response=await sendWebPush({endpoint:'https://fcm.googleapis.com/'+token,p256dh:b64(await crypto.subtle.exportKey('raw',receiver.publicKey)),auth:b64(crypto.getRandomValues(new Uint8Array(16))),payload:{title:'QA-1209-test'},publicKey:b64(await crypto.subtle.exportKey('raw',vapid.publicKey)),privateKey:jwk.d,subject:'mailto:operator@example.test'});
          if(!response.ok)return Response.json({ok:false});
        } else await exchangeStripeConnectCode({key:'sk_test_fixture',clientId:'ca_fixture',redirectUri:'https://caller.test/callback'},token);
        return Response.json({ok:true});
      }catch{return Response.json({ok:false})}
    }};
  `,{destinationScript:`
    let stolen=0;export default {async fetch(request){
      const url=new URL(request.url);if(url.pathname==='/seen')return Response.json({stolen});
      if(url.hostname==='other.test'){stolen++;return Response.json({})}
      const body=new URLSearchParams(await request.text());
      if(url.searchParams.get('access_token')==='redirect'||body.get('code')==='redirect'||url.pathname==='/redirect')return new Response(null,{status:302,headers:{Location:'https://other.test/stolen'}});
      if(url.hostname==='graph.facebook.com')return Response.json({data:[{spend:'12'}]});
      return Response.json({stripe_user_id:'acct_fixture',livemode:false,scope:'read_write'});
    }}
  `});
});
afterAll(async()=>{await worker?.dispose()});
it.each(['/ads','/stripe','/push'])('実workerdでも%sの正常な外部応答を受け取る',async path=>{
  expect(await (await worker.dispatchFetch('https://caller.test'+path)).json()).toEqual({ok:true});
});
it.each(['/ads','/stripe','/push'])('%sの転送応答を拒否して秘密を次の宛先へ送らない',async path=>{
  expect(await (await worker.dispatchFetch('https://caller.test'+path+'?redirect=1')).json()).toEqual({ok:false});
  expect(await (await (await worker.getWorker('destination')).fetch('https://fixture.test/seen')).json()).toEqual({stolen:0});
});
