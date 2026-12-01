import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from './index.js';
import { createTestD1, type SqliteD1 } from './test-utils/d1-sqlite.js';
import type { Env } from './worker-env.js';

let db: SqliteD1;

beforeEach(() => {
  db = createTestD1({ foreignKeys: true });
});

afterEach(() => {
  db.raw.close();
});

function envBindings(): Env['Bindings'] {
  return {
    DB: db.db,
    API_KEY: 'fixture-owner-key',
    DEPLOY_ENV: 'test',
  } as Env['Bindings'];
}

function send(path: string, options: { method?: string; authenticated?: boolean } = {}) {
  const headers: Record<string, string> = {};
  if (options.authenticated) {
    headers.Authorization = 'Bearer fixture-owner-key';
  }
  return app.request(path, { method: options.method ?? 'GET', headers }, envBindings());
}

describe('登録の無い /api/* の応答', () => {
  it('ログイン前は未登録経路と既存経路で同じ 401 応答を返し、道の有無を判別できない', async () => {
    const existing = await send('/api/tags');
    const existingBody = await existing.json<{ success: boolean; error: { code: string; message: string; requestId: string; fieldErrors: unknown[] } }>();
    expect(existing.status).toBe(401);
    expect(existingBody).toMatchObject({
      success: false,
      error: {
        code: 'Unauthorized',
        message: expect.any(String),
        requestId: expect.any(String),
        fieldErrors: [],
      },
    });

    for (const path of ['/api/conversion-definitions', '/api/banner-projects', '/api/hq/does-not-exist']) {
      const response = await send(path);
      const body = await response.json<{ success: boolean; error: { code: string; message: string; requestId: string; fieldErrors: unknown[] } }>();
      expect(response.status, path).toBe(existing.status);
      expect(body.success, path).toBe(false);
      expect(body.error.code, path).toBe(existingBody.error.code);
      expect(body.error.message, path).toBe(existingBody.error.message);
      expect(body.error.fieldErrors, path).toEqual([]);
    }
  });

  it.each([
    ['GET', '/api/conversion-definitions'],
    ['GET', '/api/banner-projects'],
    ['POST', '/api/conversion-definitions'],
    ['GET', '/api/hq/does-not-exist'],
    ['GET', '/api/tags/does-not-exist/sub'],
  ])('ログイン後の未登録経路 %s %s は 404 NOT_FOUND の JSON を返す', async (method, path) => {
    const response = await send(path, { method, authenticated: true });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: expect.any(String),
        requestId: expect.any(String),
        fieldErrors: [],
      },
    });
  });
});
