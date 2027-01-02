import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import Shopping from './pages/shopping/shopping.js';
import { setLiffContext } from './lib/liff-auth.js';
import { setCustomerLiffRuntime, type CustomerLiffRuntime } from './lib/liff-runtime.js';
import './index.css';

/** リッチメニューの「ショッピング」と、お支払いの後に戻る入口（?page=shopping）。同じLIFF認証・店・APIで開く。 */
export function mountShopping(container: HTMLElement, context: { liffId: string; lineUserId: string; idToken: string; sdk: CustomerLiffRuntime }): void {
  setCustomerLiffRuntime(context.sdk);
  setLiffContext(context);
  document.body.classList.add('sb-active');
  container.innerHTML = '';
  createRoot(container).render(<StrictMode><BrowserRouter><Shopping /></BrowserRouter></StrictMode>);
}
