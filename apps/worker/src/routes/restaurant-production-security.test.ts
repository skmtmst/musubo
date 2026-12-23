import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { restaurantDelivery } from './restaurant-delivery.js';
import { restaurantTest } from './restaurant-test.js';

describe('S36 本番で開かない口は、D1にも外部にも触れずに閉じる', () => {
  const paths = [
    ['GET', '/api/restaurant-test/stores'],
    ['POST', '/api/restaurant-test/delivery/webhooks/ubereats'],
    ['POST', '/internal/ubereats/sandbox-token-probe'],
  ];
  it.each([
    ...paths.map(([method, path]) => [method, path, 'production', 'false']),
    ...paths.map(([method, path]) => [method, path, 'prod', 'true']),
    // Uber の試験接続の口は、飲食店の旗が開いていても本番では使わない。
    ['POST', '/internal/ubereats/sandbox-token-probe', 'production', 'true'],
  ])('%s %s は %s・旗 %s で閉じる', async (method, path, DEPLOY_ENV, RESTAURANT_TEST_ENABLED) => {
    const prepare = vi.fn(() => { throw new Error('production test feature reached D1'); });
    const app = new Hono<Env>();
    app.route('/', restaurantDelivery); app.route('/', restaurantTest);
    const response = await app.request(path, { method }, {
      DB: { prepare }, RESTAURANT_TEST_ENABLED, DEPLOY_ENV, RT_DELIVERY_UBEREATS_PROBE_SECRET: 'fixture-probe-secret-fixture-probe-secret',
    } as unknown as Env['Bindings']);
    expect(response.status).toBe(404);
    expect(prepare).not.toHaveBeenCalled();
  });
});
