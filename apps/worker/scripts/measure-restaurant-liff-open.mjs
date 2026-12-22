// Local fixture: measure the deployed Worker LIFF entry without a LINE login or customer data.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const directory = resolve(process.argv[2] || 'apps/worker/dist/client');
const samples = Number(process.env.LIFF_OPEN_SAMPLES || 3);
const sdkUrl = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
const profile = { userId: 'U-fixture', displayName: '見本のお客さま' };
const tokyoDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
});
const today = tokyoDate.format(new Date());
const dates = Array.from({ length: 7 }, (_, i) => tokyoDate.format(new Date(Date.parse(`${today}T03:00:00Z`) + i * 86400000)));
const booking = {
  id: 'fixture-booking', storeId: 'fixture-store', startsAt: `${dates[1]}T09:00:00Z`,
  endsAt: `${dates[1]}T11:00:00Z`, guestCount: 2, status: 'confirmed', version: 1,
  holdExpiresAt: null, note: null, customerPhone: null, seatType: 'table',
};
const config = { success: true, data: { accountId: 'fixture-account', accountName: '見本の店',
  style: 'restaurant', botBasicId: '@fixture', restaurantBookingUrl: '/o?page=restaurant&token=fixture&liffId=fixture' } };
const availability = dates.map(date => ({ storeId: 'fixture-store', date, guestCount: 2,
  slots: [{ startsAt: `${date}T09:00:00Z`, endsAt: `${date}T11:00:00Z`, available: true, remainingTables: 3, seatTypes: ['table'] }],
  cancelDeadlineMinutesBefore: 0, cutoffMinutesBefore: 0 }));
// Approximate the public SDK's compressed transfer size; use a fixture for its network operations.
const sdkPadding=Buffer.concat(Array.from({length:1032},(_,i)=>createHash('sha256').update(String(i)).digest())).subarray(0,33000).toString('base64');
const sdk = `window.liff={init:async()=>{performance.mark('sdk-init-start');await new Promise(r=>setTimeout(r,300));performance.mark('sdk-init-end')},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=> 'fixture-token',getProfile:async()=>{performance.mark('profile-start');await new Promise(r=>setTimeout(r,160));performance.mark('profile-end');return ${JSON.stringify(profile)}},getFriendship:async()=>{performance.mark('friend-start');await new Promise(r=>setTimeout(r,180));performance.mark('friend-end');return {friendFlag:true}},getAccessToken:()=> 'fixture-access',closeWindow:()=>{},login:()=>{}};/*${sdkPadding}${' '.repeat(85000)}*/`;
const cache = new Map();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function send(res, body, type, cacheControl = 'no-store') {
  const content = gzipSync(body);
  res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': 'gzip', 'Content-Length': content.length, 'Cache-Control': cacheControl });
  res.end(content);
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  if (path === '/__fixture/sdk.js') return send(res, sdk, 'text/javascript', 'public,max-age=300');
  if (path === '/api/liff/config') { await wait(360); return send(res, JSON.stringify(config), 'application/json'); }
  if (path === '/api/liff/link') { await wait(550); return send(res, JSON.stringify({ success: true, data: { userId: 'fixture-uuid' } }), 'application/json'); }
  if (path === '/api/liff/restaurant/link/fixture') {
    await wait(550);
    const initial = url.searchParams.get('mineOnly')==='1' ? {dates:[],courses:[],availability:[],bookings:[booking],mineOnly:true,cancelDeadlineMinutesBefore:0} : { dates, courses: [], availability, ...(url.searchParams.get('mine') === '1' ? {bookings: [booking]} : {}) };
    return send(res, JSON.stringify({success: true, data: { id: 'fixture-store', name: '見本の店', timezone: 'Asia/Tokyo', initial }}), 'application/json');
  }
  if (path === '/api/liff/booking/settings') { await wait(230); return send(res, JSON.stringify({ liff_waitlist_enabled: true, liff_show_full_slots: true }), 'application/json'); }
  if (path === '/api/liff/customer-look') { await wait(180); return send(res, JSON.stringify({ success: true, data: { settings: { liff_theme: 'line' } } }), 'application/json'); }
  if (path.startsWith('/api/')) { res.writeHead(404); return res.end(); }
  if (path.startsWith('/assets/')) {
    const filename = resolve(directory, '.' + path);
    if (!filename.startsWith(directory + '/assets/') || !existsSync(filename)) { res.writeHead(404); return res.end(); }
    if (!cache.has(filename)) cache.set(filename, readFileSync(filename));
    return send(res, cache.get(filename), extname(filename) === '.css' ? 'text/css' : 'text/javascript', 'public,max-age=31536000,immutable');
  }
  if (path === '/favicon.ico' || path === '/icon.svg') { res.writeHead(404); return res.end(); }
  const html = readFileSync(resolve(directory, 'index.html'), 'utf8').replaceAll(sdkUrl, '/__fixture/sdk.js');
  return send(res, html, 'text/html', 'no-cache');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const all = [];
try {
  for (const mode of ['pick','mine']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 93750 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    for (let i=0; i<samples; i++) {
      const url = `${origin}/o?liffId=fixture&page=restaurant&token=fixture${mode==='mine'?'&view=mine':''}`;
      await page.goto(url, { waitUntil: 'commit' });
      await (mode==='mine'?page.getByText('2名・予約済み'):page.getByRole('radio',{name:'18:00 空きあり'})).waitFor({timeout:30000});
      const result = await page.evaluate(() => {
        const times = performance.getEntriesByType('resource').map(e => ({ name: new URL(e.name).pathname, start: Math.round(e.startTime), end: Math.round(e.responseEnd), bytes:e.encodedBodySize, transfer:e.transferSize, raw:e.decodedBodySize }));
        return { ready: Math.round(performance.now()), html:Math.round(performance.getEntriesByType('navigation')[0].responseStart), htmlEnd:Math.round(performance.getEntriesByType('navigation')[0].responseEnd), paint:performance.getEntriesByType('paint').map(e=>({name:e.name,at:Math.round(e.startTime)})), marks:performance.getEntriesByType('mark').filter(e=>/^(sdk|profile|friend)-/.test(e.name)).map(e=>({name:e.name,at:Math.round(e.startTime)})), resources:times };
      });
      if (process.env.LIFF_OPEN_ASSERT === '1') {
        const unique = name => {
          const matches = result.resources.filter(resource=>resource.name===name);
          assert.equal(matches.length,1,name);
          return matches[0];
        };
        const configRequest=unique('/api/liff/config');
        const linkRequest=unique('/api/liff/link');
        const initialRequest=unique('/api/liff/restaurant/link/fixture');
        assert.ok(configRequest.start < result.marks.find(mark=>mark.name==='sdk-init-end').at,'config must overlap SDK initialization');
        assert.ok(initialRequest.start < linkRequest.end,'initial GET must overlap linking');
        assert.equal(result.marks.filter(mark=>mark.name==='profile-start').length,1,'profile read once');
        assert.ok(!result.resources.some(resource=>resource.name==='/api/liff/restaurant/availability/week'),'no extra week request on open');
      }
      all.push({ mode, run:i+1, ...result });
      console.log(JSON.stringify(all.at(-1)));
      if(process.env.LIFF_OPEN_SCREENSHOTS && i===samples-1){
        await page.waitForTimeout(450);
        await page.screenshot({path:`${process.env.LIFF_OPEN_SCREENSHOTS}-${mode}.png`,animations:'disabled'});
      }
    }
    await context.close();
  }
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
