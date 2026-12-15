import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { Env } from '../worker-env.js';
import { sha256Hex } from '../middleware/auth.js'
import { createTestD1 } from '../test-utils/d1-sqlite.js'

const mail = vi.hoisted(() => ({ sendStaffInviteEmail: vi.fn(), sendStaffLineLinkEmail: vi.fn() }))
vi.mock('../services/staff-invite.js', () => mail)
const plain = vi.hoisted(() => vi.fn(async (_env: unknown, _input: { to: string; subject: string; body: string }) => {}))
vi.mock('../services/plain-mail.js', () => ({ sendPlainMail: plain }))

const { staff } = await import('./staff.js')

/** 役割・見せる範囲が変わった本人へ、メール通知「ログイン・権限変更」がオンのときだけ知らせる。 */

const NOW = '2026-09-08T01:00:00.000Z'
const LATER = '2026-09-09T01:00:00.000Z'
let testDb: ReturnType<typeof createTestD1>

function app() {
  const instance = new Hono<Env>()
  instance.use('*', async (c, next) => {
    c.set('staff', { id: 'admin-1', name: 'Admin One', role: 'admin', readOnly: false, permissionKeys: [] })
    await next()
  })
  instance.route('/', staff)
  return instance
}

async function seedGrant() {
  const token = `grant-${crypto.randomUUID()}`
  testDb.raw.prepare(
    `INSERT INTO auth_step_up_grants (token_hash, staff_id, purpose, expires_at, consumed_at, created_at)
     VALUES (?, 'admin-1', 'staff.permissions.change', ?, NULL, ?)`,
  ).run(await sha256Hex(token), LATER, NOW)
  return token
}

function patch(body: unknown, stepUpToken?: string, deployEnv = 'test') {
  return app().request('/api/staff/target-1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(stepUpToken ? { 'X-Step-Up-Token': stepUpToken } : {}) },
    body: JSON.stringify(body),
  }, { DB: testDb.db, ADMIN_PUBLIC_URL: 'https://admin.example.com', DEPLOY_ENV: deployEnv } as Env['Bindings'])
}

const notices = () => (testDb.raw.prepare(
  "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'auth.permission_notice.simulated' AND target_id = 'target-1'",
).get() as { n: number }).n

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(NOW))
  testDb = createTestD1({ loginPolicy: 'off' })
  plain.mockClear()
  testDb.raw.prepare(
    `INSERT INTO staff_members (id, name, email, role, api_key, is_active) VALUES ('admin-1', 'Admin One', 'admin@example.com', 'admin', 'admin-1-key', 1)`,
  ).run()
  testDb.raw.prepare(
    `INSERT INTO staff_members (id, name, email, role, api_key, is_active) VALUES ('target-1', 'Target One', 'target@example.com', 'staff', 'target-1-key', 1)`,
  ).run()
})

afterEach(() => {
  testDb.raw.close()
  vi.useRealTimers()
})

describe('権限の変更の知らせ', () => {
  it('役割を変えると、本人への知らせを1件記録する（検証・試験では送らない）', async () => {
    const res = await patch({ roleBundle: 'reception' }, await seedGrant())
    expect(res.status).toBe(200)
    expect(notices()).toBe(1)
    expect(plain).not.toHaveBeenCalled()
  })

  it('本番では本人のメールへ送る', async () => {
    const res = await patch({ roleBundle: 'reception' }, await seedGrant(), 'production')
    expect(res.status).toBe(200)
    expect(plain).toHaveBeenCalledOnce()
    expect(plain.mock.calls[0]?.[1]).toMatchObject({ to: 'target@example.com' })
  })

  it('名前だけの変更では知らせない', async () => {
    const res = await patch({ name: 'Target Renamed' })
    expect(res.status).toBe(200)
    expect(notices()).toBe(0)
  })

  it('メール通知の「ログイン・権限変更」をオフにした人には知らせない', async () => {
    testDb.raw.prepare(`UPDATE staff_members SET notification_preferences = ? WHERE id = 'target-1'`)
      .run(JSON.stringify({ security: { email: false, line: false } }))
    const res = await patch({ roleBundle: 'reception' }, await seedGrant())
    expect(res.status).toBe(200)
    expect(notices()).toBe(0)
  })
})
