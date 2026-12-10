import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { assertPreviewPolicy } from './csp-policy.mjs';

// CIの配信器だけの器。インラインスクリプトを許さず配備物をそのまま読む。
export const previewParentHtml = '<!doctype html><iframe id="booking-preview" src="/customer-booking-preview/" width="390" height="788" sandbox="allow-scripts"></iframe><script src="/__booking-preview-parent.js"></script>';
export const previewParentScript = `window.addEventListener('message',event=>{const frame=document.querySelector('iframe');if(event.origin!=='null'||event.source!==frame.contentWindow||event.data?.type!=='musubo:booking-preview:ready')return;frame.contentWindow.postMessage({type:'musubo:booking-preview:config',kind:'salon',accountName:'Synthetic',look:{preset:'natural',primaryColor:null,backgroundColor:null,headingFont:'default'}},'*')});`;

export async function verifyBookingPreview(context, base, foreignBase) {
  const response = await context.request.get(`${base}/customer-booking-preview/`);
  assert.equal(response.status(), 200);
  assertPreviewPolicy(response.headers());
  const parent = await context.newPage(), apiRequests = [];
  parent.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
  await parent.goto(`${base}/__booking-preview-parent`);
  const frame = parent.frameLocator('#booking-preview');
  await expect(frame.getByText('予約内容を選んでください', { exact: true })).toBeVisible();
  await frame.getByRole('button', { name: /カット カウンセリング/ }).click();
  await frame.getByRole('button', { name: '担当を選ぶ', exact: true }).click();
  await expect(frame.getByText('担当スタッフ', { exact: true })).toBeVisible();
  await frame.getByRole('button', { name: /担当スタッフ/ }).click();
  await frame.getByRole('button', { name: '日時を選ぶ', exact: true }).click();
  await expect(frame.getByText('13:00', { exact: true })).toBeVisible();
  const child = parent.frames().find(item => item.parentFrame());
  assert.ok(child);
  const isolation = await child.evaluate(async () => {
    const denied = read => { try { read(); return false; } catch (error) { return error.name === 'SecurityError'; } };
    await document.fonts.ready;
    return { origin: self.origin, parentDocument: denied(() => parent.document), parentFetch: denied(() => parent.fetch),
      cookies: denied(() => document.cookie), storage: denied(() => localStorage), fonts: document.fonts.check('14px "Noto Sans JP"', '予約') };
  });
  const appearance = await child.evaluate(() => ({ background: getComputedStyle(document.body).backgroundColor, headingFont: getComputedStyle(document.querySelector('h3')).fontFamily }));
  assert.equal(appearance.background, 'rgb(251, 250, 247)');
  assert.ok(appearance.headingFont.includes('Shippori Mincho'));
  assert.equal(isolation.origin, 'null');
  for (const name of ['parentDocument', 'parentFetch', 'cookies', 'storage', 'fonts']) assert.equal(isolation[name], true, name);
  assert.equal(await parent.evaluate(() => {
    try { document.querySelector('iframe').contentWindow.document; return false; } catch (error) { return error.name === 'SecurityError'; }
  }), true);
  const blocked = await child.evaluate(() => new Promise(resolve => {
    const xhr = new XMLHttpRequest(); xhr.open('POST', '/__preview-blocked-write');
    xhr.onerror = () => resolve(true); xhr.onload = () => resolve(false); xhr.send('{}');
  }));
  assert.equal(blocked, true); assert.deepEqual(apiRequests, []);
  assert.deepEqual(await child.evaluate(() => globalThis.__securityViolations.filter(event => event.directive.startsWith('script-src'))), []);
  const foreign = await context.newPage(); let rejected = false;
  foreign.on('console', message => { if (/frame-ancestors|X-Frame-Options/.test(message.text())) rejected = true; });
  foreign.on('framenavigated', item => { if (item.parentFrame() && item.url().startsWith('chrome-error://')) rejected = true; });
  await foreign.goto(foreignBase);
  await foreign.setContent(`<iframe src="${base}/customer-booking-preview/"></iframe>`);
  await expect.poll(() => rejected).toBe(true);
  await foreign.close(); await parent.close();
  return { isolation, blocked, foreignRejected: rejected, apiRequests: apiRequests.length };
}
