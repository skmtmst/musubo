import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { webinarRoutes } from './webinars.js';

// 登録済みのアーカイブの入力検査だけを HTTP で通す。業務処理は実行しない。
describe('ウェビナーのアーカイブの入力検査', () => {
  it('空の本文は受け、壊れた JSON は 400 で止める', async () => {
    const route = '/api/webinars/:id/archive';
    const handlers = webinarRoutes.routes.filter(item => item.path === route && item.method === 'POST');
    expect(handlers.length).toBeGreaterThanOrEqual(2);
    const boundary = handlers[handlers.length - 2]!.handler;
    const app = new Hono();
    app.post(route, boundary as never, c => c.json({ reached: true }));
    const send = (body: string) => app.request('/api/webinars/w1/archive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(await (await send('')).json()).toEqual({ reached: true });
    expect((await send('{')).status).toBe(400);
  });
});
