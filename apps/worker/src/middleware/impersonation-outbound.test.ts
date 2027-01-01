import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { forbidsBroadcastReservation, isForbiddenWhileImpersonating, impersonationDeniedMessage, hasConditionalOutbound, forbidsConditionalOutbound, FORBIDDEN_WHILE_IMPERSONATING } from './impersonation.js';

const outboundAction = /\/(?:send|send-segment|test-send|send-combined|reply|publish|unpublish|distribute|deliver|send-link|choose|enroll\/:friendId)$/;
// 公開が内部の定義の確定だけ、または有効化のため判断待ち。追加時は必ず用途をレビューする。
const reviewed = new Set([
  'POST /api/mileage/rewards/:id/publish',
  'POST /api/mileage/earning-rules/:id/publish',
  'POST /api/action-scores/rules/publish',
  'POST /api/qa-entries/:id/publish',
  'POST /api/line-notifications/customer-definitions/:id/publish',
  'POST /api/common-actions/:id/versions/:versionId/publish',
  'POST /api/ops/support/tickets/:id/reply',
  'POST /api/broadcast-message-assets/:id/publish',
  'POST /api/notifications/operator-rules/:id/publish',
  'POST /api/line-notifications/operator-rules/:id/publish',
  'POST /api/nen-members/photos/:id/publish',
  'POST /api/automation-drafts/:id/publish',
  'POST /api/forms/:id/publish',
  'POST /api/templates/:id/publish',
  'POST /api/auto-replies/:id/publish',
  'POST /api/reminders/:id/publish',
  'POST /api/conversions/definitions/:id/publish',
  'POST /api/webinars/:id/publish',
  'POST /api/friend-add-rules/:id/publish',
  'POST /api/scenarios/:id/publish',
  'POST /api/hq/media/:id/publish',
  'DELETE /api/hq/media/:id/publish',
  'POST /api/liff/affiliate/offers/:id/enroll',
  'POST /api/ops/applications/:applicationId/quotes/:id/send',
]);

// 間接的な起動・通知設定の有効化は、依頼に従って変更せず判断を求める。
const indirectReview = new Map([
  ['POST /api/friends/:id/tags', '判断待ち: タグ起点のシナリオ・イベントの間接実行'],
  ['POST /api/booking/admin/bookings', '本文判定: 即時通知は禁止。既定の後日通知と外部同期は判断待ち'],
  ['PATCH /api/booking/admin/bookings/:id', '本文・DB判定: 即時通知は禁止。外部同期と後日通知は判断待ち'],
  ['PATCH /api/booking/admin/board/:id', '本文・DB判定: LINE連携済みの変更通知は禁止。外部同期は判断待ち'],
]);

describe('登録された送信・公開経路と代理ログインの門', () => {
  it('新しい送信・公開経路には禁止か明示したレビュー判断を必須にする', () => {
    const routes = [...new Map(app.routes.filter(r => ['POST','PUT','PATCH','DELETE'].includes(r.method) && outboundAction.test(r.path)).map(r => [`${r.method} ${r.path}`, r])).values()];
    expect(routes.length).toBeGreaterThan(30);
    const registered = new Set(app.routes.map(r => `${r.method} ${r.path}`));
    expect([...reviewed].filter(key => !registered.has(key))).toEqual([]);
    expect([...indirectReview.keys()].filter(key => !registered.has(key))).toEqual([]);
    const missing = routes.filter(r => !isForbiddenWhileImpersonating(r.method, r.path) && !reviewed.has(`${r.method} ${r.path}`));
    expect(missing.map(r => `${r.method} ${r.path}`)).toEqual([]);
  });
  it('禁止する正規表現は実登録の経路と結び付いている', () => {
    // LINE送信先の旧ルールと旧accounts削除口は現登録に無い。既存の防御を残す。
    const missing = FORBIDDEN_WHILE_IMPERSONATING.filter(([method,pattern]) => !pattern.test('/v2/bot/message/push') && !(method === 'DELETE' && pattern.source === '^\\/api\\/accounts(?:\\/|$)')).filter(([method,pattern]) => !app.routes.some(route => route.method === method && pattern.test(route.path)));
    expect(missing.map(([method,pattern]) => `${method} ${pattern.source}`)).toEqual([]);
  });
  it('全更新系の登録表で、追加・削除と禁止判定の変更を必ずレビューする', () => {
    const routes = [...new Map(app.routes.filter(r => ['POST','PUT','PATCH','DELETE'].includes(r.method) && r.path.startsWith('/api/') && !r.path.includes('*')).map(r => [`${r.method} ${r.path}`,r])).values()];
    expect(routes.map(r => ({ route: `${r.method} ${r.path}`, policy: indirectReview.get(`${r.method} ${r.path}`) ?? (isForbiddenWhileImpersonating(r.method,r.path) ? '禁止: 顧客送信・外部書込・統括配布・契約破壊' : (hasConditionalOutbound(r.method,r.path) || (r.method === 'POST' && r.path === '/api/broadcasts') || (r.method === 'PUT' && r.path === '/api/broadcasts/:id') || (r.method === 'POST' && r.path === '/api/booking/admin/bookings/:id/reassign')) ? '本文・DB判定: 予約確定・顧客通知だけ禁止' : reviewed.has(`${r.method} ${r.path}`) ? '許可: 定義確定・有効化は要判断' : '許可: 既存の認証・経路権限を維持') })).sort((a,b)=>a.route.localeCompare(b.route))).toMatchSnapshot();
  });
  it('dry-run と通知の解決は残し、適用・再送は拒否する', () => {
    expect(forbidsConditionalOutbound('POST','/api/rich-menu-groups/id/reconcile',{dryRun:false})).toBe(true);
    expect(forbidsConditionalOutbound('POST','/api/rich-menu-groups/id/reconcile',{})).toBe(false);
    expect(forbidsConditionalOutbound('POST','/api/line-notifications/deliveries/id/retry',{action:'resolve'})).toBe(false);
    expect(forbidsConditionalOutbound('POST','/api/line-notifications/deliveries/id/retry',{action:'retry'})).toBe(true);
  });
  it.each([
    ['POST','/api/nen-campaigns/deliveries/pending-now'],
    ['POST','/api/booking/admin/calendar-sync/retry'],
    ['POST','/api/rich-menu-groups/id/test-apply/revert'],
    ['POST','/api/broadcasts/id/send-segment'], ['POST','/api/hq/broadcasts/id/test-send'],
    ['POST','/api/broadcasts/id/ab-test/choose'], ['POST','/api/restaurant-test/google/posts/id/remove'],
    ['POST','/api/scenarios/id/enroll/friend'], ['POST','/api/support/email/threads/id/reply'],
    ['POST','/api/rich-menu-groups/id/publish'], ['DELETE','/api/friends/id/rich-menu'],
  ])('%s %s を禁止する', (method,path) => expect(isForbiddenWhileImpersonating(method,path)).toBe(true));
  it('予約の作成・継続は拒否し、下書きと予約解除は許可する', () => {
    expect(forbidsBroadcastReservation({scheduledAt:'2030-01-01'})).toBe(true);
    expect(forbidsBroadcastReservation({},'scheduled')).toBe(true);
    expect(forbidsBroadcastReservation({saveAsDraft:true,scheduledAt:'2030-01-01'},'scheduled')).toBe(false);
    expect(forbidsBroadcastReservation({scheduledAt:null},'scheduled')).toBe(false);
    expect(forbidsBroadcastReservation({},'draft')).toBe(false);
  });
  it('運営の正規経路・閲覧は門を増やさない', () => {
    expect(isForbiddenWhileImpersonating('POST','/api/ops/support/tickets/id/reply')).toBe(false);
    expect(isForbiddenWhileImpersonating('GET','/api/broadcasts')).toBe(false);
    expect(impersonationDeniedMessage('POST','/api/broadcasts/id/send')).toContain('送信');
  });
});
