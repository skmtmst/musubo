import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import { jstDate as japanDate, jstDateOffset as japanDateOffset } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { visibleAccountId } from './site-tracking-scope.js';
import { consumePublicIngressReceipt, getMeasurementSite, siteAllowsHost, normalizeSiteHost } from '@line-crm/db';
import {
  recordSiteEvent,
  linkVisitorToFriend,
  getPageViewSummary,
  getFriendSiteEvents,
  getOrCreateSiteTrackingKey,
  getSiteTrackingAccountId,
  SITE_EVENT_TYPES,
  type SiteConsent,
  type SiteEventType,
  getSiteTrackingSummary,
  getSiteConsentSummary,
  recordSiteConsentDecision,
} from '@line-crm/db';
import { isCalendarDate as isExistingCalendarDate } from '@line-crm/shared';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono';


import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts, getVisibleLineAccountScope } from '../services/account-access.js';
import { accountFeatureIsEnabled } from '../services/feature-enforcement.js';

/**
 * 自社サイトの行動記録。
 *
 * 埋め込んだJSから送られてくる訪問と操作を受け取る。
 *
 * 受け口（/api/site/collect）は認証しない。計測鍵はページのソースに出る
 * 公開識別子であり、LINEアカウントへの帰属にだけ使う。
 * その代わりレート制限を掛け、受け取る中身を厳しく絞る。
 */
const siteTracking = new Hono<Env>();

/** cookie に入れる訪問者ID。形だけ確かめる（中身は当てにしない）。 */
const VISITOR_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TRACKING_KEY_PATTERN = /^hk_(?:[a-f0-9]{32}|9f3a2c81b4)$/;

/**
 * CORS。
 *
 * 外のサイトから叩かれるので許可が要る。オリジンを絞らないのは、
 * 導入先のドメインをこちら側で先に知ることができないため。
 * 代わりに、受け取るものを「記録するだけで何も返さない」に留めている。
 * 読み出しの経路（一覧・集計）はこの許可の対象にしない。
 */
function corsHeaders(): Record<string, string> {
  return {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

siteTracking.options('/api/site/collect', (c) => c.body(null, 204, { ...corsHeaders(), ...(c.req.header('Origin') ? { 'Access-Control-Allow-Origin': c.req.header('Origin')! } : {}) }));

// POST /api/site/collect — 訪問と操作の記録
//
// 認証しない。成功も失敗も 204 で返し、中身は何も返さない。
// エラーの形を返すと、外から叩いて内部の様子を探れてしまう。
siteTracking.post('/api/site/collect', inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<{
      visitorId?: unknown;
      eventType?: unknown;
      host?: unknown;
      path?: unknown;
      label?: unknown;
      valueNum?: unknown;
      referrer?: unknown;
      trackingKey?: unknown;
      siteId?: unknown;
      sourceEventId?: unknown;
      consent?: unknown;
      consentDecision?: unknown;
    }>();

    const visitorId = String(body.visitorId ?? '');
    const trackingKey = String(body.trackingKey ?? '');
    if (!VISITOR_ID_PATTERN.test(visitorId) || !TRACKING_KEY_PATTERN.test(trackingKey)) {
      return c.body(null, 204, corsHeaders());
    }
    const lineAccountId = await getSiteTrackingAccountId(c.env.DB, trackingKey);
    if (!lineAccountId) return c.body(null, 204, corsHeaders());
    const siteId = typeof body.siteId === 'string' ? body.siteId : '';
    const sourceEventId = typeof body.sourceEventId === 'string' ? body.sourceEventId : '';
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(sourceEventId)) return c.body(null, 204, corsHeaders());
    const site = siteId ? await getMeasurementSite(c.env.DB, siteId) : null;
    if (!site || site.stopped_at !== null || site.line_account_id !== lineAccountId) return c.body(null, 204, corsHeaders());
    const origin = c.req.header('Origin');
    let host: string | null = null;
    try { if (origin && ['https:', 'http:'].includes(new URL(origin).protocol)) host = normalizeSiteHost(new URL(origin).hostname); } catch { /* 不正な送信元は記録しない。 */ }
    if (!host || !await siteAllowsHost(c.env.DB, siteId, host)) return c.body(null, 204, corsHeaders());
    c.header('Access-Control-Allow-Origin', origin!);


    // 計測がオフのaccountへは書かない（ site_tracking）。それでも204を
    // 返すのは、埋め込み先の公開サイトから設定状態を推測させないため。
    if (!(await accountFeatureIsEnabled(c.env.DB, lineAccountId, 'site_tracking'))) {
      return c.body(null, 204, corsHeaders());
    }

    // 同意。granted のときだけ行動を記録する。
    // declined/unset は件数だけ数えて、閲覧そのものは1件も残さない。
    const consent = (['granted', 'declined', 'unset'] as const)
      .includes(body.consent as SiteConsent)
      ? (body.consent as SiteConsent)
      : 'unset';
    if (body.consentDecision === 'granted' || body.consentDecision === 'declined') {
      await recordSiteConsentDecision(c.env.DB, lineAccountId, body.consentDecision);
    }

    const eventType = String(body.eventType ?? 'page_view');
    if (!(SITE_EVENT_TYPES as readonly string[]).includes(eventType)) {
      return c.body(null, 204, corsHeaders());
    }

    if (!await consumePublicIngressReceipt(c.env.DB, { kind: 'site_event', scopeId: siteId, key: sourceEventId })) return c.body(null, 204, corsHeaders());
    await recordSiteEvent(c.env.DB, {
      visitorId,
      lineAccountId,
      eventType: eventType as SiteEventType,
      consent,
      host,
      // クエリ文字列の除去は recordSiteEvent の中で行う。
      // 受け口ごとに書くと、必ずどこかで忘れる。
      path: body.path,
      label: body.label == null ? null : String(body.label),
      valueNum:
        body.valueNum == null || Number.isNaN(Number(body.valueNum))
          ? null
          : Math.trunc(Number(body.valueNum)),
      referrer: body.referrer,
    });
    return c.body(null, 204, corsHeaders());
  } catch (err) {
    // 記録に失敗しても 204。外のサイトの画面が、こちらの都合で
    // エラーを出すべきではない。
    logger.error("site_tracking.site_collect_create_failed");
    return c.body(null, 204, corsHeaders());
  }
});

// GET /api/site/script.js — 埋め込むJS
//
// 認証しない。ページの <script src> から読まれる。
siteTracking.get('/api/site/script.js', (c) => {
  const origin = c.env.WORKER_URL || new URL(c.req.url).origin;
  // 埋め込むJSはここで組み立てる。ファイルに置くと、Worker のURLを
  // 差し込めない（環境ごとに違うため）。
  const script = `(function () {
  var ENDPOINT = ${JSON.stringify(`${origin}/api/site/collect`)};
  // #819: 成果の計測口。タグの data-site にサイトIDを書くと、
  // 許可ドメイン上の到達を成果として数える。同意が無い間は送らない。
  var CV_ENDPOINT = ${JSON.stringify(`${origin}/api/public/web-conversions`)};
  var TRACKING_KEY = document.currentScript && document.currentScript.getAttribute('data-key');
  var SITE_ID = document.currentScript && document.currentScript.getAttribute('data-site');
  var COOKIE = 'lh_visitor';
  var CONSENT_COOKIE = 'lh_consent';
  var YEAR = 365 * 24 * 60 * 60;

  function readCookie() {
    var m = document.cookie.match(/(?:^|; )lh_visitor=([^;]*)/);
    return m ? m[1] : null;
  }
  function readConsent() {
    var m = document.cookie.match(/(?:^|; )lh_consent=([^;]*)/);
    return m && (m[1] === 'granted' || m[1] === 'declined') ? m[1] : null;
  }
  function writeConsent(value) {
    document.cookie = CONSENT_COOKIE + '=' + value + ';path=/;max-age=' + YEAR + ';SameSite=Lax';
  }
  function makeId() {
    // crypto があれば使う。無い環境でも動くよう時刻と乱数で作る。
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID().replace(/-/g, '');
    return String(Date.now()) + Math.random().toString(36).slice(2, 12);
  }
  function visitorId() {
    var id = readCookie();
    if (id) return id;
    id = makeId();
    // SameSite=Lax。別サイトからの遷移でも読める必要がある。
    document.cookie = COOKIE + '=' + id + ';path=/;max-age=' + YEAR + ';SameSite=Lax';
    return id;
  }
  function send(payload) {
    if (!TRACKING_KEY || !SITE_ID) return;
    payload.visitorId = visitorId();
    payload.trackingKey = TRACKING_KEY;
    payload.siteId = SITE_ID;
    payload.sourceEventId = payload.sourceEventId || makeId();
    // 同意の状態 (#818)。granted 以外はサーバー側で記録せず件数だけ数える。
    payload.consent = readConsent() || 'unset';
    var body = JSON.stringify(payload);
    // ページを離れる瞬間でも送れるよう sendBeacon を優先する。
    if (navigator.sendBeacon) {
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
      return;
    }
    fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {});
  }

  // 成果の計測 (#819)。サイトIDがあるタグだけが呼ぶ。
  // 許可ドメイン・同意・友だちとの結び付きの判定は受け口側で行う。
  function sendConversion(path) {
    if (!SITE_ID) return;
    if (readConsent() !== 'granted') return;
    var payload = {
      siteId: SITE_ID,
      visitorId: visitorId(),
      host: location.hostname,
      path: path,
      consent: 'granted',
      sourceEventId: makeId(),
    };
    var body = JSON.stringify(payload);
    if (navigator.sendBeacon) {
      navigator.sendBeacon(CV_ENDPOINT, new Blob([body], { type: 'application/json' }));
      return;
    }
    fetch(CV_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {});
  }

  // 同意の案内。答えるまで計測しない。サイト側で独自に同意を取る場合は
  // window.lhConsent(true/false) を呼べばこの案内は出ない。
  function answer(decision) {
    writeConsent(decision);
    var bar = document.getElementById('lh-consent');
    if (bar) bar.parentNode.removeChild(bar);
    send({ eventType: 'page_view', consentDecision: decision, host: location.hostname, path: location.pathname });
    // 同意した瞬間の閲覧も成果の対象にする(許可ドメインなら)。
    if (decision === 'granted') sendConversion(location.pathname);
  }
  function showConsentBanner() {
    if (readConsent() || document.getElementById('lh-consent') || !document.body) return;
    var bar = document.createElement('div');
    bar.id = 'lh-consent';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', '閲覧の記録について');
    bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483000;background:#fff;border-top:1px solid #ddd;padding:12px 16px;font:13px/1.6 sans-serif;color:#333;display:flex;flex-wrap:wrap;align-items:center;gap:10px;justify-content:flex-end;box-shadow:0 -2px 8px rgba(0,0,0,.08)';
    var text = document.createElement('span');
    text.style.cssText = 'flex:1;min-width:200px';
    text.textContent = '広告の効果を知るため、この端末での閲覧を記録してよいですか？';
    var no = document.createElement('button');
    no.type = 'button';
    no.textContent = '記録しない';
    no.style.cssText = 'padding:8px 16px;border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer;font-size:13px';
    var yes = document.createElement('button');
    yes.type = 'button';
    yes.textContent = '記録してよい';
    yes.style.cssText = 'padding:8px 16px;border:none;border-radius:6px;background:#06c755;color:#fff;cursor:pointer;font-size:13px';
    no.addEventListener('click', function () { answer('declined'); });
    yes.addEventListener('click', function () { answer('granted'); });
    bar.appendChild(text);
    bar.appendChild(no);
    bar.appendChild(yes);
    document.body.appendChild(bar);
  }
  window.lhConsent = function (granted) {
    answer(granted ? 'granted' : 'declined');
  };

  // 訪問。ホストとパスだけを送る。クエリ文字列はサーバー側でも落とすが、
  // 送らないに越したことはない。
  send({ eventType: 'page_view', host: location.hostname, path: location.pathname, referrer: document.referrer || null });
  sendConversion(location.pathname);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', showConsentBanner);
  } else {
    showConsentBanner();
  }

  // data-lh-event を付けた要素のクリック。
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-lh-event]') : null;
    if (!el) return;
    send({ eventType: 'click', host: location.hostname, path: location.pathname, label: el.getAttribute('data-lh-event') });
  }, true);

  // 外から呼べるようにしておく。購入完了などをページ側から送れる。
  window.lhTrack = function (label, valueNum) {
    send({ eventType: 'custom', host: location.hostname, path: location.pathname, label: label, valueNum: valueNum });
  };
})();`;

  return c.body(script, 200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    // 変わることはほとんど無いが、Worker のURLが変わる可能性はある。
    // 1時間で見直す程度にしておく。
    'Cache-Control': 'public, max-age=3600',
  });
});

// POST /api/site/link — 訪問者と友だちを結びつける
//
// LIFF やフォームの中から呼ぶ。ここは認証済みの経路から呼ばれる前提だが、
// 友だちIDを当てられても「その人の行動が紐づく」だけで、情報は返さない。
siteTracking.post('/api/site/link', requireRole('owner', 'admin', 'staff'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<{ visitorId?: unknown; friendId?: unknown; via?: unknown }>();
    const visitorId = String(body.visitorId ?? '');
    const friendId = String(body.friendId ?? '');
    if (!VISITOR_ID_PATTERN.test(visitorId) || !friendId) {
      return inputError(c, { success: false, error: 'visitorId と friendId が必要です' }, 400, ["visitorId","friendId"]);
    }
    const friend = await c.env.DB.prepare(
      'SELECT line_account_id FROM friends WHERE id = ?',
    ).bind(friendId).first<{ line_account_id: string | null }>();
    if (!friend?.line_account_id
      || !await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [friend.line_account_id])) {
      return c.json({ success: false, error: '対象が見つかりません' }, 404);
    }
    const via = ['entry_route', 'liff', 'form', 'manual'].includes(String(body.via))
      ? (String(body.via) as 'entry_route' | 'liff' | 'form' | 'manual')
      : 'manual';
    const linked = await linkVisitorToFriend(c.env.DB, visitorId, friend.line_account_id, friendId, via);
    // 既に別の人と結びついていたら false。上書きしないので、
    // 「結びつかなかった」ことだけ伝える。
    return c.json({ success: true, data: { linked } });
  } catch (err) {
    throw err;
  }
});

// GET /api/site/summary — 計測が動いているかと、その内訳
siteTracking.get('/api/site/tracking-key', requireRole('owner', 'admin', 'staff'), async (c) => {
  const accountId = await visibleAccountId(c);
  if (typeof accountId !== 'string') return accountId;
  try {
    const trackingKey = await getOrCreateSiteTrackingKey(c.env.DB, accountId);
    return c.json({ success: true, data: { accountId, trackingKey } });
  } catch (err) {
    throw err;
  }
});

siteTracking.get('/api/site/summary', requireRole('owner', 'admin', 'staff'), async (c) => {
  const accountId = await visibleAccountId(c);
  if (typeof accountId !== 'string') return accountId;
  try {
    const [summary, consent] = await Promise.all([
      getSiteTrackingSummary(c.env.DB, accountId),
      getSiteConsentSummary(c.env.DB, accountId),
    ]);
    return c.json({ success: true, data: { ...summary, consent } });
  } catch (err) {
    throw err;
  }
});

// GET /api/site/pages — ページ別の閲覧数（管理画面用）
siteTracking.get('/api/site/pages', requireRole('owner', 'admin', 'staff'), async (c) => {
  const accountId = await visibleAccountId(c);
  if (typeof accountId !== 'string') return accountId;
  try {
    const now = new Date();
    const to = c.req.query('to') ?? japanDate(now);
    const from =
      c.req.query('from') ??
      japanDateOffset(-30, now);
    if (!isExistingCalendarDate(from) || !isExistingCalendarDate(to)) {
      return c.json({ success: false, error: '期間は 2026-08-01 の形で指定してください' }, 400);
    }
    const items = await getPageViewSummary(c.env.DB, {
      lineAccountId: accountId, from, to: `${to}T23:59:59.999`,
    });
    return c.json({ success: true, data: items });
  } catch (err) {
    throw err;
  }
});

// GET /api/friends/:id/site-events — 1人の行動履歴（友だち詳細用）
siteTracking.get('/api/friends/:id/site-events', requireRole('owner', 'admin', 'staff'), async (c) => {
  try {
    const friendId = c.req.param('id');
    const friend = await c.env.DB.prepare(
      `SELECT line_account_id FROM friends WHERE id = ? AND ${liveCustomerCondition('friends')}`,
    ).bind(friendId).first<{ line_account_id: string | null }>();
    if (!friend?.line_account_id
      || !await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [friend.line_account_id])) {
      return c.json({ success: false, error: '対象が見つかりません' }, 404);
    }
    const items = await getFriendSiteEvents(c.env.DB, friendId, friend.line_account_id, 100);
    return c.json({
      success: true,
      data: items.map((e) => ({
        id: e.id,
        eventType: e.event_type,
        host: e.host,
        path: e.path,
        label: e.label,
        occurredAt: e.occurred_at,
      })),
    });
  } catch (err) {
    throw err;
  }
});

export { siteTracking };
