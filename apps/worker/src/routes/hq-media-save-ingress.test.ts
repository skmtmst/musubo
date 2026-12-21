import { afterEach, beforeEach, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { hqMediaMessageBoundary } from '../middleware/hq-media-message-boundary.js';
import { friendAddRules } from './friend-add-rules.js';
import { automations } from './automations.js';
import { lineNotifications } from './line-notifications.js';
import { hqSupport } from './hq-support.js';
import { clientErrors } from './client-errors.js';
import { ecCommerce } from './ec-commerce.js';

const preview = 'https://worker.test/api/hq/media/synthetic/content';
let db: SqliteD1;
let app: Hono<Env>;
const json = (method: string, body: unknown) => ({ method,
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'synthetic-hq-media-ingress-test' },
  body: JSON.stringify(body) });
beforeEach(() => {
  db = createTestD1();
  db.raw.prepare("INSERT INTO tenants (id,name) VALUES ('tenant-1','Synthetic')").run();
  db.raw.prepare(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,is_active,tenant_id)
    VALUES ('account-1','synthetic','Synthetic','','',1,'tenant-1')`).run();
  app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.env = { DB: db.db } as Env['Bindings'];
    c.set('staff', { id: 'synthetic', name: 'Synthetic', role: 'owner', readOnly: false, tenantId: 'tenant-1' });
    await next();
  });
  app.use('/api/*', hqMediaMessageBoundary);
  app.route('/', friendAddRules);
  app.route('/', automations);
  app.route('/', lineNotifications);
  app.route('/', ecCommerce);
  app.route('/', hqSupport);
  app.route('/', clientErrors);
});
afterEach(() => db.raw.close());

it('T1 real: 友だち追加ルールの文面を保存前に拒否する', async () => {
  const response = await app.request('/api/friend-add-rules/drafts?account_id=account-1', json('POST', {
    accountId: 'account-1', friendKind: 'first_time', name: 'Synthetic', priority: 1,
    definition: { messageType: 'text', messageText: preview, routeIds: [], actions: [], timing: 'immediate' },
  }));
  expect.soft(response.status).toBe(422);
  expect(db.raw.prepare("SELECT COUNT(*) AS n FROM friend_add_rule_versions WHERE definition_snapshot LIKE ?").get(`%${preview}%`)).toEqual({ n: 0 });
});
it('T1 real: オートメーションのサービスへ渡す下書き全体を保存前に拒否する', async () => {
  const created = await app.request('/api/automation-templates/welcome-scenario/drafts?account_id=account-1', json('POST', { operationKey: 'synthetic-create' }));
  expect(created.status).toBe(201);
  const body = await created.json() as { data: { id: string; draftVersionId: string } };
  // content単独はbuildMessageの既存防御もある。paramsの別名の項目にも見本URLを残さない。
  const response = await app.request(`/api/automation-drafts/${body.data.id}?account_id=account-1`, json('PUT', {
    expectedDraftVersionId: body.data.draftVersionId, name: 'Synthetic', eventType: 'friend_add',
    triggerConfig: {}, conditions: {}, actions: [{ id: 'send', type: 'send_message',
      params: { messageType: 'text', content: 'Synthetic', imageUrl: preview }, onFailure: 'stop' }],
  }));
  expect.soft(response.status).toBe(422);
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM automation_versions WHERE action_config LIKE ?').get(`%${preview}%`)).toEqual({ n: 0 });
});
it('T1 real: LINE通知の下書き文面を保存前に拒否する', async () => {
  const response = await app.request('/api/line-notifications/customer-definitions', json('POST', {
    lineAccountId: 'account-1', key: 'synthetic', name: 'Synthetic', category: 'shipping', sourceEventType: 'ec.order.shipped',
    draft: { lineTemplate: [{ type: 'text', text: preview }] },
  }));
  expect.soft(response.status).toBe(422);
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM customer_notification_definitions WHERE draft_config_json LIKE ?').get(`%${preview}%`)).toEqual({ n: 0 });
});
it.each([preview, 'https://worker.test/images/synthetic.png'])('T1 real: EC通知の画像URLを保存時に確認する (%s)', async imageUrl => {
  const response = await app.request('/api/ec-commerce/settings/ec.order.confirmed?lineAccountId=account-1', json('PUT', {
    isEnabled: false, title: 'Synthetic', introText: '', outroText: '', buttonLabel: '', buttonUrl: '', imageUrl,
  }));
  expect.soft(response.status).toBe(imageUrl === preview ? 422 : 200);
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM ec_notification_account_settings WHERE image_url = ?').get(imageUrl))
    .toEqual({ n: imageUrl === preview ? 0 : 1 });
});

it('T1 real: 見本URLを引用した問い合わせとエラー報告は送れる', async () => {
  const inquiry = await app.request('/api/hq/support/requests', json('POST', {
    kind: 'bug', subject: 'Synthetic URL report', body: `読めません: ${preview}`,
  }));
  expect(inquiry.status).toBe(201);
  expect(db.raw.prepare('SELECT body FROM hq_support_requests').get()).toEqual({ body: `読めません: ${preview}` });
  const error = await app.request('/api/client-errors', json('POST', { message: `読めません: ${preview}` }));
  expect(error.status).toBeGreaterThanOrEqual(200);
  expect(error.status).toBeLessThan(300);
});

it.each([false,true])('U1 real: Slack署名付きeventsは見本URLを引用しても200 (staff=%s)', async authenticated => {
  const { codexSlackEvents } = await import('./codex-slack-events.js');
  const { signSlackRequest } = await import('../services/slack-signature.js');
  const target=new Hono<Env>();
  if(authenticated) target.use('*',async(c,next)=>{c.set('staff',{id:'synthetic',name:'Synthetic',role:'owner',readOnly:false,tenantId:'tenant-1'});await next();});
  target.use('/api/*',hqMediaMessageBoundary);target.route('/',codexSlackEvents);
  const body=JSON.stringify({type:'url_verification',challenge:'synthetic-challenge',text:preview});
  const timestamp=String(Math.floor(Date.now()/1000));
  const response=await target.request('/api/integrations/slack/events',{
    method:'POST',body,headers:{'Content-Type':'application/json','x-slack-request-timestamp':timestamp,
      'x-slack-signature':await signSlackRequest('synthetic-test-only',timestamp,body)},
  },{SLACK_SIGNING_SECRET:'synthetic-test-only',CODEX_SLACK_USER_ID:'synthetic',CODEX_MENTION_QUEUE:{send:async()=>{}}} as unknown as Env['Bindings']);
  expect(response.status).toBe(200);expect(await response.text()).toBe('synthetic-challenge');
});
