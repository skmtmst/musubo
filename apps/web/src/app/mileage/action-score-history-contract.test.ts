import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'

const REQUIRE_FROM_WORKER = createRequire(join(process.cwd(), '../worker/package.json'))
const WORKER_SRC = join(process.cwd(), '../worker/src/')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('スコアの計算理由を明細からたどれる', () => {
  it('APIは前後の点数・発生日時・実行者・動かした方法まで返す', async () => {
    const { createTestD1 } = await import(/* @vite-ignore */ join(WORKER_SRC, 'test-utils/d1-sqlite.ts'))
    const testD1 = createTestD1({ loginPolicy: 'off' })
    const sqlite = testD1.raw as { prepare: (sql: string) => { run: (...args: unknown[]) => void } }
    sqlite.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1')`).run()
    sqlite.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
       VALUES ('acc-1', 'ch-1', '公式A', 'tok', 'sec', 'tenant-1')`,
    ).run()
    sqlite.prepare(
      `INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope)
       VALUES ('owner-1', '担当A', 'owner', 'key-owner-score', 'tenant-1', 'all')`,
    ).run()
    sqlite.prepare(
      `INSERT INTO friends (id, line_user_id, display_name, line_account_id)
       VALUES ('friend-1', 'U001', '山田', 'acc-1')`,
    ).run()

    const { authMiddleware } = await import(/* @vite-ignore */ join(WORKER_SRC, 'middleware/auth.ts'))
    const { scoring } = await import(/* @vite-ignore */ join(WORKER_SRC, 'routes/scoring.ts'))
    const { actionScoreRules } = await import(/* @vite-ignore */ join(WORKER_SRC, 'routes/action-score-rules.ts'))
    const { Hono } = REQUIRE_FROM_WORKER('hono') as {
      Hono: new () => {
        use: (path: string, mw: unknown) => void
        route: (path: string, sub: unknown) => void
        request: (path: string, init?: RequestInit, env?: unknown) => Promise<Response>
      }
    }
    const app = new Hono()
    app.use('/api/*', authMiddleware)
    app.route('/', scoring)
    app.route('/', actionScoreRules)

    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer key-owner-score' }
    const added = await app.request('/api/action-scores/adjustments', {
      method: 'POST',
      headers: {
        ...headers,
        'Idempotency-Key': '11111111-1111-4111-8111-111111111111',
        'X-Confirm-Irreversible': 'action-score-adjustment',
      },
      body: JSON.stringify({ friendId: 'friend-1', accountId: 'acc-1', direction: 'increase', amount: 12, reason: '相談対応' }),
    }, { DB: testD1.db })
    expect([200, 201]).toContain(added.status)

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      const reqHeaders = new Headers(init?.headers)
      reqHeaders.set('Authorization', 'Bearer key-owner-score')
      return app.request(`${url.pathname}${url.search}`, { method: init?.method ?? 'GET', headers: reqHeaders }, { DB: testD1.db })
    })

    const res = await api.scoring.friendScore('friend-1')
    expect(res.success).toBe(true)
    expect(res.data.currentScore).toBe(12)
    expect(res.data.history).toHaveLength(1)
    expect(res.data.history[0]).toMatchObject({
      scoreChange: 12,
      scoreBefore: 0,
      scoreAfter: 12,
      mode: 'manual',
      executedByStaffName: '担当A',
    })
    expect(typeof res.data.history[0]?.occurredAt).toBe('string')
  })
})

describe('同じイベントを再実行してもスコアが二重にならない', () => {
  it('同一の不変IDで自動スコアを2回適用しても1回分しか増えない', async () => {
    const { createTestD1 } = await import(/* @vite-ignore */ join(WORKER_SRC, 'test-utils/d1-sqlite.ts'))
    const testD1 = createTestD1({ loginPolicy: 'off' })
    const sqlite = testD1.raw as { prepare: (sql: string) => { run: (...args: unknown[]) => void } }
    sqlite.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1')`).run()
    sqlite.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
       VALUES ('acc-1', 'ch-1', '公式A', 'tok', 'sec', 'tenant-1')`,
    ).run()
    sqlite.prepare(
      `INSERT INTO friends (id, line_user_id, display_name, line_account_id)
       VALUES ('friend-1', 'U001', '山田', 'acc-1')`,
    ).run()
    sqlite.prepare(
      `INSERT INTO scoring_rules (id, name, event_type, score_value, is_active)
       VALUES ('rule-1', 'メッセージ受信', 'message_received', 5, 1)`,
    ).run()

    const { applyScoring, getFriendScore } = await import(/* @vite-ignore */ join(process.cwd(), '../../packages/db/src/scoring.ts'))
    await applyScoring(testD1.db, 'friend-1', 'message_received', 'evt-stable-1')
    await applyScoring(testD1.db, 'friend-1', 'message_received', 'evt-stable-1')
    expect(await getFriendScore(testD1.db, 'friend-1')).toBe(5)
  })
})
