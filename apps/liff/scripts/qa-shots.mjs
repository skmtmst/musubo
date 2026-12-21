/**
 * LIFF 撮影モードの台本。手元のブラウザで各画面を撮影・点検する。
 *
 * 前提 (別々の端末で起動しておく):
 *   1. 偽 API: `node apps/liff/scripts/qa-mock.mjs` (:8790)
 *   2. 撮影ビルド: `VITE_LIFF_QA=1 VITE_API_BASE=http://localhost:8790 npx vite build`
 *      のあと `npx vite preview --port 3002`
 *      (開発時は `VITE_LIFF_QA=1 VITE_API_BASE=http://localhost:8790 npx vite --port 3002`
 *       でもよい)
 *
 * 動かし方: `node apps/liff/scripts/qa-shots.mjs [保存先]`
 *   QA_BASE_URL (既定 http://localhost:3002) / QA_MOCK_URL (既定 http://localhost:8790)
 *
 * 375×812 と 414×896 で、通常・読み込み中・失敗(API 500) を撮る。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const BASE = process.env.QA_BASE_URL ?? 'http://localhost:3002';
const MOCK = process.env.QA_MOCK_URL ?? 'http://localhost:8790';
const OUT = process.argv[2] ?? 'apps/liff/scripts/qa-shots-out';

const VIEWPORTS = process.env.QA_WIDTHS ? process.env.QA_WIDTHS.split(',').map(Number).map(width => ({ name: `${width}x896`, width, height: 896 })) : [
  { name: '375x812', width: 375, height: 812 },
  { name: '414x896', width: 414, height: 896 },
];

async function setMock(next) {
  const res = await fetch(`${MOCK}/__qa/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(next),
  });
  if (!res.ok) throw new Error(`mock state failed: ${res.status}`);
}

async function resetMock() {
  await fetch(`${MOCK}/__qa/reset`, { method: 'POST' });
}

const failures = [];

/**
 * カレンダーで空きのある日を月をまたいで探し、2番目に早い日を選ぶ。
 * （1つしか無ければその1つ。今月に空きが無い時は次の月へ送る）
 */
async function pickOpenDay(p) {
  // 最初の月は空きのある月まで自動で送られるので、空き日の出現を待つ。
  const waitOpen = () =>
    p.getByRole('button', { name: /空きあり/ }).first().waitFor({ timeout: 20000 }).catch(() => {});
  await waitOpen();
  for (let i = 0; i < 12; i++) {
    const days = p.getByRole('button', { name: /空きあり/ });
    const count = await days.count();
    if (count > 0) {
      await days.nth(Math.min(1, count - 1)).click();
      return;
    }
    const next = p.getByRole('button', { name: '次の月' });
    if (!(await next.isEnabled())) return;
    await next.click();
    await waitOpen();
  }
}

/** @param {{ mock?: object, waitMs?: number, after?: (page) => Promise<void> }} opts */
async function shot(page, viewport, name, url, opts = {}) {
  await resetMock();
  if (opts.mock) await setMock(opts.mock);
  try {
    await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(opts.waitMs ?? 1500);
    if (opts.after) await opts.after(page);
    if (name === 'booking-done') await page.getByRole('button', { name: '予約の履歴を見る', exact: true }).waitFor();
    if (name === 'booking-confirm') {
      const submit = page.getByRole('button', { name: 'この内容で予約をリクエストする', exact: true });
      await submit.waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'この内容で予約をリクエストする' && !button.disabled));
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
    measurements.push({ width: viewport.width, name, overflow });
    // 固定帯を長い全体画像へ合成せず、実際の表示範囲の上端/下端で確認する。
    await page.screenshot({ path: join(OUT, viewport.name, `${name}.png`), fullPage: false });
    const hasLowerContent = await page.evaluate(() => scrollY + innerHeight < document.documentElement.scrollHeight - 1);
    if (hasLowerContent) {
      await page.evaluate(async () => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await page.screenshot({ path: join(OUT, viewport.name, `${name}-bottom.png`), fullPage: false });
    }
    if (overflow !== 0) throw new Error(`横はみ出し ${overflow}px`);
    console.log(`ok ${viewport.name}/${name}`);
  } catch (err) {
    failures.push(`${viewport.name}/${name}: ${err.message}`);
    console.error(`ng ${viewport.name}/${name}: ${err.message}`);
  } finally {
    await resetMock();
  }
}

const measurements = [];
const browser = await chromium.launch();
try {
  for (const viewport of VIEWPORTS) {
    mkdirSync(join(OUT, viewport.name), { recursive: true });
    const page = await browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 2,
    });

    await page.addInitScript(() => {
      const RealDate = Date;
      window.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : ['2026-10-07T09:00:00+09:00'])); } static now() { return new RealDate('2026-10-07T09:00:00+09:00').getTime(); } };
    });
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/liff/files/11111111-1111-4111-8111-111111111111/download') return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { success: true, data: { id: '11111111-1111-4111-8111-111111111111', url: `${u.origin}/images/chat-attachments/11111111-1111-4111-8111-111111111111?expires=1&signature=fixture`, expiresAt: '2099-01-01T00:00:00Z', filename: '人工の添付.png', mimeType: 'image/png', size: 100, kind: 'image' } } });
      if (u.pathname === '/api/liff/affiliate/statements/qa-statement-1/download' && u.searchParams.get('issue') === '1') return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { success: true, data: { url: `${u.origin}${u.pathname}?expires=1&signature=fixture`, expiresAt: '2099-01-01T00:00:00Z' } } });
      return ['localhost', '127.0.0.1', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(u.hostname) || ['data:', 'blob:'].includes(u.protocol) ? route.continue() : route.abort();
    });
    page.on('pageerror', e => failures.push(`${viewport.name}/runtime: ${e.message}`));
    // 予約 (メニュー→担当→日時→確認→完了まで進める)
    await shot(page, viewport, 'booking', '/booking?liffId=qa', { waitMs: 2000 });
    await shot(page, viewport, 'booking-staff', '/booking?liffId=qa', {
      waitMs: 2000,
      after: async (p) => {
        await p.getByRole('button', { name: /トリミング（小型犬）/ }).click();
        await p.getByRole('button', { name: '担当を選ぶ' }).click();
      },
    });
    await shot(page, viewport, 'booking-datetime', '/booking?liffId=qa', {
      waitMs: 2000,
      after: async (p) => {
        await p.getByRole('button', { name: /トリミング（小型犬）/ }).click();
        await p.getByRole('button', { name: '担当を選ぶ' }).click();
        await p.getByRole('button', { name: /指名なし/ }).click();
        await p.getByRole('button', { name: '日時を選ぶ' }).click();
      },
    });
    await shot(page, viewport, 'booking-calendar', '/booking?liffId=qa', {
      waitMs: 2000,
      after: async (p) => {
        await p.getByRole('button', { name: /トリミング（小型犬）/ }).click();
        await p.getByRole('button', { name: '担当を選ぶ' }).click();
        await p.getByRole('button', { name: /指名なし/ }).click();
        await p.getByRole('button', { name: '日時を選ぶ' }).click();
        await p.getByRole('radio', { name: 'カレンダー' }).click();
      },
    });
    await shot(page, viewport, 'booking-calendar-selected', '/booking?liffId=qa', {
      waitMs: 2000,
      after: async (p) => {
        await p.getByRole('button', { name: /トリミング（小型犬）/ }).click();
        await p.getByRole('button', { name: '担当を選ぶ' }).click();
        await p.getByRole('button', { name: /指名なし/ }).click();
        await p.getByRole('button', { name: '日時を選ぶ' }).click();
        await p.getByRole('radio', { name: 'カレンダー' }).click();
        // 空き日を月をまたいで探す（今月に空きが無い時もある）。
        // 2番目に早い空き日を選び、その日の時刻を選んだ状態で撮る。
        await pickOpenDay(p);
        await p.getByRole('button', { name: 'この日の時間を選ぶ' }).click();
        await p.getByRole('button', { name: '13:00', exact: true }).first().click();
      },
    });
    await shot(page, viewport, 'booking-loading', '/booking?liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'booking-error', '/booking?liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2000,
    });
    await shot(page, viewport, 'booking-confirm', '/booking?liffId=qa', {
      waitMs: 1500,
      after: async (p) => {
        await p.getByRole('button', { name: /トリミング（小型犬）/ }).click();
        await p.getByRole('button', { name: '担当を選ぶ' }).click();
        await p.getByRole('button', { name: /指名なし/ }).click();
        await p.getByRole('button', { name: '日時を選ぶ' }).click();
        await p.getByRole('button', { name: '13:00', exact: true }).first().click();
        await p.getByRole('button', { name: '次へ' }).click();
      },
    });
    await shot(page, viewport, 'booking-card-policy', '/booking?liffId=qa', {
      mock: { features: ['cancellation'] }, waitMs: 2000,
      after: async p => {
        await p.getByRole('button', { name: /トリミング（小型犬）/ }).click();
        await p.getByRole('button', { name: '担当を選ぶ', exact: true }).click();
        await p.getByRole('button', { name: /指名なし/ }).click();
        await p.getByRole('button', { name: '日時を選ぶ', exact: true }).click();
        await p.getByRole('button', { name: '13:00', exact: true }).first().click();
        await p.getByRole('button', { name: '次へ', exact: true }).click();
        const consent = p.getByRole('checkbox', { name: 'キャンセル料の決まりを確認しました' });
        await consent.waitFor();
        const submit = p.getByRole('button', { name: '試験のカードを登録して予約する', exact: true });
        if (!(await submit.isDisabled())) throw new Error('未同意では送信しない');
        await consent.click();
        if (await submit.isDisabled()) throw new Error('同意したら試験の予約を選べる');
        await consent.click();
        if (!(await submit.isDisabled())) throw new Error('同意を外したら送信しない');
      },
    });
    await shot(page, viewport, 'booking-done', '/booking?liffId=qa', {
      waitMs: 1500,
      after: async (p) => {
        await p.getByRole('button', { name: /トリミング（小型犬）/ }).click();
        await p.getByRole('button', { name: '担当を選ぶ' }).click();
        await p.getByRole('button', { name: /指名なし/ }).click();
        await p.getByRole('button', { name: '日時を選ぶ' }).click();
        await p.getByRole('button', { name: '13:00', exact: true }).first().click();
        await p.getByRole('button', { name: '次へ' }).click();
        await p.getByRole('button', { name: 'この内容で予約をリクエスト' }).click();
        await p.waitForTimeout(1500);
      },
    });

    // 予約履歴
    await shot(page, viewport, 'booking-history', '/booking/history?liffId=qa', { waitMs: 2000 });
    await shot(page, viewport, 'booking-history-loading', '/booking/history?liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'booking-history-error', '/booking/history?liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2000,
    });

    await shot(page, viewport, 'booking-paid-cancel', '/booking/history?liffId=qa', {
      waitMs: 2000,
      after: async p => {
        await p.getByRole('button', { name: 'キャンセル', exact: true }).first().click();
        await p.getByRole('alertdialog').waitFor();
        await p.getByRole('button', { name: 'キャンセルする（試験返金）', exact: true }).waitFor();
      },
    });

    // イベント一覧 (自分のイベント予約)
    await shot(page, viewport, 'events-me', '/events/me?liffId=qa', { waitMs: 2000 });
    await shot(page, viewport, 'events-me-loading', '/events/me?liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'events-me-error', '/events/me?liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2000,
    });

    // イベント詳細
    await shot(page, viewport, 'event-detail', '/events/qa-event-1?liffId=qa', { waitMs: 2000 });
    await shot(page, viewport, 'event-detail-loading', '/events/qa-event-1?liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'event-detail-error', '/events/qa-event-1?liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2000,
    });

    // イベント確認
    await shot(page, viewport, 'event-confirm', '/events/qa-event-1/confirm?slotId=qa-slot-1&liffId=qa', {
      waitMs: 2000,
    });
    await shot(page, viewport, 'event-confirm-loading', '/events/qa-event-1/confirm?slotId=qa-slot-1&liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'event-confirm-error', '/events/qa-event-1/confirm?slotId=qa-slot-1&liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2000,
    });

    // イベント完了 (確定・承認待ち・キャンセル待ちの3種)
    await shot(page, viewport, 'event-done', '/events/qa-event-1/done?bookingId=qa-1&status=confirmed&startsAt=2026-10-01T10:00:00%2B09:00&liffId=qa');
    await shot(page, viewport, 'event-done-pending', '/events/qa-event-1/done?bookingId=qa-1&status=requested&liffId=qa');
    await shot(page, viewport, 'event-done-waitlisted', '/events/qa-event-1/done?status=waitlisted&startsAt=2026-10-01T10:00:00%2B09:00&liffId=qa');

    // 待ちの案内 (準備→確定→失敗)
    await shot(page, viewport, 'waitlist', '/?eventWaitlistToken=qa-token-1&liffId=qa');
    await shot(page, viewport, 'waitlist-confirmed', '/?eventWaitlistToken=qa-token-1&liffId=qa', {
      after: async (p) => {
        await p.getByRole('button', { name: 'この席を取る' }).click();
        await p.waitForTimeout(1200);
      },
    });
    await shot(page, viewport, 'waitlist-error', '/?eventWaitlistToken=qa-token-1&liffId=qa', {
      mock: { fail: 'all' },
      after: async (p) => {
        await p.getByRole('button', { name: 'この席を取る' }).click();
        await p.waitForTimeout(1200);
      },
    });

    // アフィリエイト
    await shot(page, viewport, 'affiliate', '/affiliate?liffId=qa', { waitMs: 2500 });
    await shot(page, viewport, 'affiliate-loading', '/affiliate?liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'affiliate-error', '/affiliate?liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2500,
    });

    // ウェビナー (配信中・開始前)
    await shot(page, viewport, 'webinar-live', '/webinar/qa-webinar?liffId=qa', { waitMs: 2500 });
    await shot(page, viewport, 'webinar-live-loading', '/webinar/qa-webinar?liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'webinar-live-error', '/webinar/qa-webinar?liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2500,
    });
    await shot(page, viewport, 'webinar-waiting', '/webinar/qa-webinar-waiting?liffId=qa', { waitMs: 2000 });

    // フォーム
    await shot(page, viewport, 'form', '/forms/qa-form-1?liffId=qa', { waitMs: 2000 });
    await shot(page, viewport, 'form-loading', '/forms/qa-form-1?liffId=qa', {
      mock: { delayMs: 5000 },
      waitMs: 1200,
    });
    await shot(page, viewport, 'form-error', '/forms/qa-form-1?liffId=qa', {
      mock: { fail: 'all' },
      waitMs: 2000,
    });

    for (const [name, url] of [
      ['mypage', '/mypage'], ['affiliate', '/affiliate'], ['stamps', '/visit-stamps'],
      ['file', '/files/11111111-1111-4111-8111-111111111111'],
      ['statement', '/statements/qa-statement-1'], ['webinar', '/webinars/qa-webinar'],
    ]) await shot(page, viewport, name, `${url}?liffId=qa`, { waitMs: 2000, after: async p => {
      if (name === 'file') await p.getByRole('button', { name: 'ファイルを開く', exact: true }).waitFor();
      if (name === 'statement') await p.getByRole('button', { name: '明細を開く', exact: true }).waitFor();
      if (name === 'affiliate') await p.getByRole('region', { name: '会員証' }).waitFor();
      if (name === 'mypage') await p.getByText('お知らせの受け取り', { exact: true }).waitFor();
      if (name === 'stamps') await p.getByRole('button', { name: '店員に見せる', exact: true }).waitFor();
    } });
    await shot(page, viewport, 'mypage-tickets', '/mypage?liffId=qa', { waitMs: 2000, after: async p => { await p.getByRole('button', { name: /回数券/ }).click(); await p.getByText('10回券', { exact: true }).waitFor();
      const detail = p.getByText('残り 9 回・2027/4/1 まで', { exact: true });
      const fits = await detail.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); return new Set([...range.getClientRects()].map(rect => Math.round(rect.y))).size === 1 && el.scrollWidth <= el.clientWidth + 1; });
      if (!fits) throw new Error('回数券の期限を枠内の1行で読める');
    } });
    await page.close();
  }
} finally {
  await browser.close();
  await resetMock().catch(() => undefined);
}

writeFileSync(join(OUT, 'layout.json'), JSON.stringify({ measurements, failures }, null, 2));
if (failures.length > 0) {
  console.error(`\n${failures.length} shots failed:`);
  for (const f of failures) console.error(`- ${f}`);
  process.exit(1);
}
console.log(`\ndone. out=${OUT}`);
