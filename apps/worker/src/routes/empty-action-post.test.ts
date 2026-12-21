import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { lineAccounts } from './line-accounts.js';
import { adPlatforms } from './ad-platforms.js';
import { autoReplies } from './auto-replies.js';
import { autoReplyRuns } from './auto-reply-runs.js';
import { reminders } from './reminders.js';
import { webhooks } from './webhooks.js';

// 登録済みルートの入力検査をHTTPで通す。業務処理は実行しない。
const cases = [
  [lineAccounts, '/api/line-accounts/:id/restore', '/api/line-accounts/x/restore'],
  [adPlatforms, '/api/ad-platforms/:id/connect', '/api/ad-platforms/x/connect'],
  [adPlatforms, '/api/ad-platforms/logs/:id/retry', '/api/ad-platforms/logs/x/retry'],
  [autoReplies, '/api/auto-replies/:id/restore', '/api/auto-replies/x/restore'],
  [autoReplyRuns, '/api/auto-reply-runs/:id/retry', '/api/auto-reply-runs/x/retry'],
  [reminders, '/api/reminders/:id/restore', '/api/reminders/x/restore'],
  [webhooks, '/api/webhooks/incoming/:id/restore', '/api/webhooks/incoming/x/restore'],
  [webhooks, '/api/webhooks/outgoing/:id/restore', '/api/webhooks/outgoing/x/restore'],
] as const;

describe('本文を使わない操作の入力検査', () => {
  it.each(cases)('%s %s は空本文を受け、壊れたJSONは拒む', async (router, route, url) => {
    const handlers = router.routes.filter(item => item.path === route && item.method === 'POST');
    expect(handlers.length).toBeGreaterThanOrEqual(2);
    const boundary = handlers[handlers.length - 2]!.handler;
    const app = new Hono();
    app.post(route, boundary as never, c => c.json({ reached: true }));
    const send = (body: string) => app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(await (await send('')).json()).toEqual({ reached: true });
    expect((await send('{')).status).toBe(400);
  });
});
