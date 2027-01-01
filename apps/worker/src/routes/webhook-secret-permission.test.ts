import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { inputJsonBoundary } from '../lib/input-errors.js';
import { requireWebhookSecretOwner } from './webhook-secret-permission.js';
import type { Env } from '../worker-env.js';

function server(role: 'owner' | 'admin') {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { role } as Env['Variables']['staff']); await next(); });
  app.put('/settings', inputJsonBoundary({}, { maxBytes: 256 * 1024 }), requireWebhookSecretOwner, c => c.json({success:true}));
  return app;
}
it.each([['owner', {secret:'sample'}, 200], ['admin', {name:'sample'}, 200], ['admin', {secret:'sample'}, 403]] as const)('検査済みの編集を役割に従って扱う: %s %j', async (role, body, status) => {
  const response = await server(role).request('/settings', {method:'PUT', headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  expect(response.status).toBe(status);
});
it('本文の容量制限を編集の判定より先に適用する', async () => {
  const response = await server('admin').request('/settings', {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({secret:'sample',name:'x'.repeat(256*1024)})});
  expect(response.status).toBe(413);
});
