import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { apiContractMiddleware } from '../middleware/api-contract.js';
import type { Env } from '../worker-env.js';
const report = vi.hoisted(() => vi.fn(async () => false));
vi.mock('../services/codex-slack-relay.js', () => ({ reportHarnessErrorToSlack: report }));
import { UnexpectedRouteError, unhandledWorkerError } from './unhandled-error.js';
afterEach(() => vi.restoreAllMocks());

it('S01の応答・ログ・通知の事故番号を、共通の依頼番号と同じにする', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = new Hono<Env>();
  app.use('*', apiContractMiddleware);
  app.get('/api/friends/:id', () => { throw new Error('private-customer secret-token'); });
  app.onError(unhandledWorkerError);
  const response = await app.request('/api/friends/private-customer?token=secret-token', {
    headers: { 'X-Request-ID': 'untrusted-customer' },
  }, {} as Env['Bindings']);
  const body = await response.json<{ incidentId: string; error: { requestId: string } }>();
  expect(response.status).toBe(500);
  expect(body.incidentId).toMatch(/^[0-9a-f-]{36}$/);
  expect(body.error.requestId).toBe(body.incidentId);
  expect(response.headers.get('X-Request-ID')).toBe(body.incidentId);
  expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual({
    timestamp: expect.any(String), code: 'unhandled_worker_error', level: 'error', source: 'http',
    requestId: body.incidentId, invocationId: body.incidentId,
  });
  expect(report).toHaveBeenLastCalledWith(expect.anything(), {
    source: 'worker', message: 'unhandled_worker_error', path: 'GET /api/friends/:id', incidentId: body.incidentId,
  });
  expect(JSON.stringify([body, log.mock.calls, report.mock.calls])).not.toMatch(/private-customer|secret-token|untrusted-customer/);
});

it('例外は既存どおり500にまとめ、依頼番号を通知・応答・ログへ渡す', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = new Hono<Env>();
  app.use('*', apiContractMiddleware);
  app.get('/api/unavailable', () => { throw new HTTPException(503, { res: new Response(JSON.stringify({ error: 'SERVICE_UNAVAILABLE' }), { status: 503, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } }) }); });
  app.onError(unhandledWorkerError);
  const response = await app.request('/api/unavailable', {}, {} as Env['Bindings']);
  const body = await response.json<{ error: { code: string; requestId: string } }>();
  expect(response.status).toBe(500);
  expect(response.headers.get('Retry-After')).toBeNull();
  expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
  expect(response.headers.get('X-Request-ID')).toBe(body.error.requestId);
  expect(JSON.parse(String(log.mock.calls[0][0])).requestId).toBe(body.error.requestId);
  expect(report).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ incidentId: body.error.requestId }));
});

it('個別の案内・復旧データ・ヘッダーを保ち、依頼番号を一度だけ通知する', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = new Hono<Env>();
  app.use('*', apiContractMiddleware);
  app.get('/api/recipes/:id/clone', (c) => {
    c.header('Retry-After', '30');
    throw new UnexpectedRouteError(c, {
      success: false, error: '作れませんでした。何も作られていません',
      code: 'CLONE_TRANSACTION_FAILED', runId: 'private-run',
      data: { completedChunks: 2, total: 5 },
    });
  });
  app.onError(unhandledWorkerError);
  const pending: Promise<unknown>[] = [];
  const response = await app.request('/api/recipes/private-customer/clone?token=private-token', {}, {} as Env['Bindings'], {
    waitUntil(promise) { pending.push(promise); }, passThroughOnException() {}, props: {},
  });
  await Promise.all(pending);
  const body = await response.json<{ incidentId: string; error: { code: string; message: string; requestId: string } }>();
  expect(response.status).toBe(500);
  expect(response.headers.get('Retry-After')).toBe('30');
  expect(body).toMatchObject({
    success: false, runId: 'private-run', data: { completedChunks: 2, total: 5 },
    error: { code: 'CLONE_TRANSACTION_FAILED', message: '作れませんでした。何も作られていません', requestId: body.incidentId },
  });
  expect(body.incidentId).toMatch(/^[0-9a-f-]{36}$/);
  expect(response.headers.get('X-Request-ID')).toBe(body.incidentId);
  expect(log).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    source: 'worker', message: 'unhandled_worker_error', path: 'GET /api/recipes/:id/clone', incidentId: body.incidentId,
  });
  expect(pending).toHaveLength(1);
  expect(JSON.stringify([log.mock.calls, report.mock.calls])).not.toMatch(/private-|token=/);
});

it('Slack通知の失敗も固定の事件名で記録し、利用者への案内を失わない', async () => {
  report.mockRejectedValueOnce(new Error('private-customer token=private-token'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = new Hono<Env>();
  app.get('/api/failure', (c) => { throw new UnexpectedRouteError(c, { success: false, error: '保存できませんでした' }); });
  app.onError(unhandledWorkerError);
  const response = await app.request('/api/failure');
  await Promise.resolve();
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ success: false, error: '保存できませんでした', incidentId: expect.any(String) });
  expect(log.mock.calls.map(([raw]) => JSON.parse(String(raw)).code)).toEqual(['unhandled_worker_error', 'worker.report_error_to_slack_failed']);
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-|token=/);
});

it('差し込みの未解決は障害番号付き500へ変換せず理由付き422にする',async()=>{
  const {RecipientInterpolationError}=await import('./recipient-interpolation-error.js');
  const app=new Hono<Env>();
  app.get('/api/recipient-value',()=>{throw new RecipientInterpolationError([{token:'answer:form-id:block-id',reason:'missing_answer'}]);});
  app.onError(unhandledWorkerError);
  const res=await app.request('/api/recipient-value',{},{} as Env['Bindings']);
  expect(res.status).toBe(422);
  expect(await res.json()).toMatchObject({code:'RECIPIENT_INTERPOLATION_UNRESOLVED',data:{failures:[{reason:'missing_answer'}]}});
});

it('フォルダ500の原因分類だけを依頼番号に結び、SQLやIDをログ・通知・応答へ出さない', async () => {
  const { FolderWriteFailure } = await import('./folder-write-failure.js');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  report.mockClear();
  const app = new Hono<Env>();
  app.use('*', apiContractMiddleware);
  app.patch('/api/tag-groups/:id', () => {
    throw new FolderWriteFailure(new Error('D1_ERROR: no such column: private-name; SQL UPDATE folders WHERE id=private-id token=secret'), 'tag_group_update');
  });
  app.onError(unhandledWorkerError);
  const response = await app.request('/api/tag-groups/private-id', { method: 'PATCH' }, {} as Env['Bindings']);
  const body = await response.json<{ incidentId: string; error: { code: string } }>();
  expect(response.status).toBe(500);
  expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
  expect(log.mock.calls.map(([raw]) => JSON.parse(String(raw)).code)).toEqual(['unhandled_worker_error', 'folder_write.schema_column']);
  expect(log.mock.calls.every(([raw]) => JSON.parse(String(raw)).requestId === body.incidentId)).toBe(true);
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ incidentId: body.incidentId, folderWrite: { operation: 'tag_group_update', reason: 'schema_column' } }));
  expect(JSON.stringify([body, log.mock.calls, report.mock.calls])).not.toMatch(/private-|token=|UPDATE folders/);
});

it('未公開クーポンの拒否は422で理由を返し障害通知しない', async () => {
  const { CouponDeliveryBlockedError, COUPON_DELIVERY_MESSAGE } = await import('../services/coupon-delivery-error.js');
  report.mockClear();
  const app = new Hono<Env>();
  app.post('/send', () => { throw new CouponDeliveryBlockedError(); });
  app.onError(unhandledWorkerError);
  const response = await app.request('/send', { method: 'POST' }, {} as Env['Bindings']);
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ success: false, code: 'COUPON_NOT_DELIVERABLE', error: COUPON_DELIVERY_MESSAGE });
  expect(report).not.toHaveBeenCalled();
});
