import { DEFAULT_CUSTOMER_LOOK, PREVIEW_CONFIG, PREVIEW_READY, readMenuPreviewConfig, readPreviewConfig, type MenuPreviewConfig, type PreviewConfig } from '@line-crm/shared';
import { createPreviewTransport } from './transport.js';
import workerDocument from '../../worker/index.html?raw';
import './styles.css';
// 予約のCSSは各本物の入口が読み込む。管理画面のCSSはこの文書へ入れない。
let started = false;
type OpenedMenu = { config: MenuPreviewConfig; render?: (config: MenuPreviewConfig) => void };
let menu: OpenedMenu | null = null;
/** 見本の中だけで使う通信と本人。本物の入口を呼ぶ前に整える。 */
async function prepare(config: PreviewConfig) {
  // 配備用HTMLの基本CSSも原本から読む（写した値を別に持たない）。
  const baseStyle=document.createElement('style');
  baseStyle.textContent=workerDocument.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
  if(config.kind!=='consult'){
    document.head.insertBefore(baseStyle,document.head.firstChild);
    const {applyCustomerLook}=await import('../../worker/src/client/customer-look.js');applyCustomerLook(config.look);
  }
  // iframeの中だけ。native fetchへのフォールバックはなく、CSPも通信を拒否する。
  window.fetch = createPreviewTransport(config);
  document.addEventListener('click', event => { if ((event.target as Element).closest('a')) event.preventDefault(); });
  const sdk = { getProfile: async () => ({ userId: 'sample-user', displayName: '見本のお客さま' }), getAccessToken: () => null, closeWindow: () => {} };
  const ctx = { liffId: 'sample-liff', lineUserId: 'sample-user', idToken: 'sample-not-a-token', sdk };
  const app = document.getElementById('app')!;
  return { app, ctx };
}
async function start(config: PreviewConfig) {
  if (started) return;
  started = true;
  const { app, ctx } = await prepare(config);
  if (config.kind === 'event') {
    await import('./event.css');
    const { mountEventBooking } = await import('../../worker/src/client/event-booking/main.js');
    mountEventBooking(app, ctx, { kind: 'detail', eventId: 'sample-event' });
  } else if (config.kind === 'restaurant') {
    const { mountRestaurant } = await import('../src/restaurant-entry.js');
    history.replaceState(null, '', `${location.pathname}?page=restaurant&token=sample-store`);
    mountRestaurant(app, ctx);
  } else if (config.kind === 'salon') {
    const {mountSalonBooking}=await import('../src/salon-entry.js');
    mountSalonBooking(app,ctx);
  } else {
    const { setLiffContext } = await import('../src/lib/liff-auth.js');setLiffContext(ctx);
    const {mountConsultPreview}=await import('./consult.js');
    mountConsultPreview(app);
  }
}
/** 料理の編集の見本。2回目からは、開いたまま内容だけを替える。 */
async function showMenu(config: MenuPreviewConfig) {
  if (menu) { menu.config = config; menu.render?.(config); return; }
  if (started) return;
  started = true;
  const opened: OpenedMenu = { config };
  menu = opened;
  const { app, ctx } = await prepare({ type: PREVIEW_CONFIG, kind: 'restaurant', look: config.look, accountName: config.storeName });
  const { setLiffContext } = await import('../src/lib/liff-auth.js');
  setLiffContext(ctx);
  const { mountMenuPreview } = await import('./menu.js');
  opened.render = mountMenuPreview(app, ctx.sdk);
  opened.render(opened.config);
}
function showError(){document.getElementById('app')!.textContent='見本を読み込めませんでした。画面を開き直してください。'}
window.addEventListener('message', event => {
  if (event.source !== parent || event.origin !== location.origin) return;
  const config = readPreviewConfig(event.data);
  if (config) return void start(config).catch(showError);
  const menuConfig = readMenuPreviewConfig(event.data);
  if (menuConfig) void showMenu(menuConfig).catch(showError);
});
if (parent !== window) parent.postMessage({ type: PREVIEW_READY }, location.origin);
else {
  const kind = new URLSearchParams(location.search).get('kind') ?? 'salon';
  const config = readPreviewConfig({ type: 'musubo:booking-preview:config', kind, accountName: '見本の店', look: DEFAULT_CUSTOMER_LOOK });
  if (config) void start(config).catch(showError);
}
