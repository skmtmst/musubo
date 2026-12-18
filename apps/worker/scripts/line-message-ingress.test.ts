import { expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../src/worker-env.js';
import { hqMediaMessageBoundary } from '../src/middleware/hq-media-message-boundary.js';
import { lineMessageBoundaryExclusion, matchesLineMessageSaveRoute } from '../src/middleware/line-message-save-routes.js';

// Honoが実際に登録した入口を使用する。import先のハンドラー、.on、ループ、
// 子ルーターのprefixも解決済みで、JSONを読む方法や項目名には依存しない。
import { app as workerApp } from '../src/index.js';

it('本文を受ける入口を含む全登録が対象または理由付き除外に分類され、実際の境界も一致する', async () => {
  expect(workerApp.routes.some(route => route.path === '/api/*' && route.handler === hqMediaMessageBoundary)).toBe(true);
  const routes = workerApp.routes.filter(route => route.path.startsWith('/api/'))
    .map(route => ({ method: route.method, path: route.path }));
  expect(routes.length).toBeGreaterThan(500);
  expect(routes.filter(route => !matchesLineMessageSaveRoute(route.method, route.path)
    && !lineMessageBoundaryExclusion(route.method, route.path))).toEqual([]);
  const app = new Hono<Env>();
  app.use('*', async (c,next) => { c.set('staff',{id:'synthetic',name:'Synthetic',role:'owner',readOnly:false,tenantId:'synthetic'}); await next(); });
  app.use('/api/*', hqMediaMessageBoundary);
  app.all('*', async c => c.json(await c.req.json()));
  const failures = [];
  for (const route of routes.filter(route => !['GET', 'OPTIONS'].includes(route.method))) {
    const path = route.path.replace(/:[^/]+/g, 'synthetic').replace(/\*/g, 'synthetic');
    const response = await app.request(path, {
      method: route.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unknownField: '/api/hq/media/synthetic/content' }),
    });
    const publication = route.method === 'POST' && /^\/api\/hq\/(broadcasts|templates)$/.test(path)
      || route.method === 'PATCH' && /^\/api\/hq\/(broadcasts|templates)\/[^/]+$/.test(path);
    const expected = lineMessageBoundaryExclusion(route.method, path) || publication ? 200 : 422;
    if (response.status !== expected) failures.push({ ...route, status: response.status, expected });
  }
  expect(failures).toEqual([]);
});

it('別名の項目・validatedInputBody・サービスへの委譲を含め、新しいAPIも登録不要で保護する', async () => {
  const app = new Hono<Env>();
  app.use('*', async (c,next) => { c.set('staff',{id:'synthetic',name:'Synthetic',role:'owner',readOnly:false,tenantId:'synthetic'}); await next(); });
  app.use('/api/*', hqMediaMessageBoundary);
  const saved: unknown[] = [];
  const save = (value: unknown) => { saved.push(value); return { success: true }; };
  app.post('/api/new-a', async c => c.json(save(await c.req.json())));
  app.put('/api/new-b', async c => { c.set('validatedInputBody', await c.req.json<Record<string, unknown>>()); return c.json(save(c.get('validatedInputBody'))); });
  app.on(['PATCH','DELETE'], '/api/new-c', async c => c.json(save(await c.req.json())));
  for (const [method, path] of [['POST','/api/new-a'],['PUT','/api/new-b'],['PATCH','/api/new-c'],['DELETE','/api/new-c']]) {
    const response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ anotherName: '/api/hq/media/synthetic/content' }) });
    expect(response.status).toBe(422);
  }
  expect(saved).toEqual([]);
});
