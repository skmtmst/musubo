import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import VisitStamps from './pages/visit-stamps.js';
import VisitStampQr from './pages/visit-stamp-qr.js';
import { setLiffContext } from './lib/liff-auth.js';
import { setCustomerLiffRuntime, type CustomerLiffRuntime } from './lib/liff-runtime.js';
import './index.css';

/** 別URLへの転送を挟まず、同じLIFF認証・店・APIで既存画面を開く。 */
export function mountVisitStamps(container: HTMLElement, context: { liffId: string; lineUserId: string; idToken: string; sdk?: CustomerLiffRuntime }): void {
  if (context.sdk) setCustomerLiffRuntime(context.sdk);
  setLiffContext(context);
  document.body.classList.add('sb-active');
  container.innerHTML = '';
  createRoot(container).render(<StrictMode><BrowserRouter><VisitStamps /></BrowserRouter></StrictMode>);
}

/** 店頭・店員のQR（/visit-stamps/qr）。押印の後にカードへ進めるよう、同じ住所の決まりで2画面を持つ。 */
export function mountVisitStampQr(container: HTMLElement, context: { liffId: string; lineUserId: string; idToken: string; sdk: CustomerLiffRuntime }): void {
  setCustomerLiffRuntime(context.sdk);
  setLiffContext(context);
  document.body.classList.add('sb-active');
  container.innerHTML = '';
  createRoot(container).render(<StrictMode><BrowserRouter><Routes>
    <Route path="/visit-stamps/qr" element={<VisitStampQr />} />
    <Route path="*" element={<VisitStamps />} />
  </Routes></BrowserRouter></StrictMode>);
}
