// 見本のmain.tsxを通さず、公開側の入口とCSSを独立して描く照合用。
// 実通信をしないため応答データとLINEスタブだけ共用する。ローカル専用。
import {DEFAULT_CUSTOMER_LOOK,readPreviewConfig,PREVIEW_CONFIG,type CustomerLook} from '@line-crm/shared';
import {createPreviewTransport} from '../../../apps/liff/preview/transport';
import workerDocument from '../../../apps/worker/index.html?raw';

const params=new URLSearchParams(location.search);
const config=readPreviewConfig({type:PREVIEW_CONFIG,kind:params.get('kind')??'salon',look:{...DEFAULT_CUSTOMER_LOOK,preset:params.get('preset')??'line'} as CustomerLook,accountName:'見本 本店'});
if(!config)throw new Error('invalid sample');
window.fetch=createPreviewTransport(config);
const base=document.createElement('style');base.textContent=workerDocument.match(/<style>([\s\S]*?)<\/style>/)?.[1]??'';if(config.kind!=='consult'){document.head.insertBefore(base,document.head.firstChild);(await import('../../../apps/worker/src/client/customer-look')).applyCustomerLook(config.look);}
const ctx={liffId:'sample-liff',lineUserId:'sample-user',idToken:'sample-not-a-token',sdk:(await import('../../../apps/liff/preview/line-sdk')).default};
const app=document.getElementById('app')!;
if(config.kind==='event'){
 await import('./reference.css');
 (await import('../../../apps/worker/src/client/event-booking/main')).mountEventBooking(app,ctx,{kind:'detail',eventId:'sample-event'});
}else if(config.kind==='restaurant'){
 history.replaceState(null,'',`${location.pathname}?page=restaurant&token=sample-store`);
 (await import('../../../apps/liff/src/restaurant-entry')).mountRestaurant(app,ctx);
}else if(config.kind==='salon'){
 (await import('../../../apps/liff/src/salon-entry')).mountSalonBooking(app,ctx);
}else{
 (await import('../../../apps/liff/src/lib/liff-auth')).setLiffContext(ctx);
 const {createRoot}=await import('react-dom/client');const {MemoryRouter}=await import('react-router-dom');
 const {default:App}=await import('../../../apps/liff/src/app');const {default:Scope}=await import('../../../apps/liff/src/components/customer-style-scope');
 const {default:Look}=await import('../../../apps/liff/src/components/liff-look-scope');await import('../../../apps/liff/src/index.css');
 createRoot(app).render(<MemoryRouter initialEntries={['/booking']}><Look><Scope><App/></Scope></Look></MemoryRouter>);
}
