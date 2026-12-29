import { expect, test, vi } from 'vitest';
const processRestaurantEvents = vi.hoisted(() => vi.fn(async () => undefined));
const sweepIntakeSync = vi.hoisted(() => vi.fn(async () => ({ checked: 0, attempted: 0, failed: 0 })));
vi.mock('./services/restaurant-events.js', () => ({ processRestaurantEvents }));
vi.mock('./services/restaurant-delivery-intake-sync.js', () => ({ sweepIntakeSync }));
const { default: worker } = await import('./index.js');
test('REM3-07 毎分の実scheduledハンドラが飲食イベントの再試行を起動する', async () => {
 await worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() } as ScheduledEvent,
   {} as import('./index.js').Env['Bindings'], { waitUntil: vi.fn() } as unknown as ExecutionContext);
 expect(processRestaurantEvents).toHaveBeenCalledOnce();
});
test('毎分の実scheduledハンドラが、飲食店の機能が有効な時だけ配達の受付をそろえる処理を起動する', async () => {
 sweepIntakeSync.mockClear();
 const run = (env: Record<string, string>) => worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() } as ScheduledEvent,
   env as unknown as import('./index.js').Env['Bindings'], { waitUntil: vi.fn() } as unknown as ExecutionContext);
 await run({ DEPLOY_ENV: 'production' });
 expect(sweepIntakeSync).not.toHaveBeenCalled();
 await run({ DEPLOY_ENV: 'production', RESTAURANT_TEST_ENABLED: 'true' });
 expect(sweepIntakeSync).toHaveBeenCalledOnce();
});
