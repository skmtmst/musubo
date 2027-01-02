import { ACCOUNT_STYLES } from '@line-crm/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Hono } from '../../../../../worker/node_modules/hono'
import { gettingStarted } from '../../../../../worker/src/routes/getting-started.js'
import type { AuthenticatedStaff } from '../../../../../worker/src/middleware/auth/principal/auth.js'
import { createTestD1, type SqliteD1 } from '../../../../../worker/src/test-utils/d1-sqlite.js'
import type { Env } from '../../../../../worker/src/worker-env.js'
import { api } from '@/lib/api'
import { summarizeFirstSteps } from '@/v8/dashboard/first-steps-model'
import { buildStepsFromApi } from './steps'

/* 接続の確認の記録から、本物の口の返事を通して、画面に出す並びまでを確かめる。 */
const savedFetch = globalThis.fetch
let f: SqliteD1

beforeEach(() => {
  f = createTestD1()
  f.raw.exec(`INSERT OR IGNORE INTO tenants(id,name) VALUES('default','本部');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active) VALUES('a','c','店','','','default',1);
    INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('s','店長','owner','k','default');`)
  const app = new Hono<Env>()
  app.use('*', async (c, next) => { c.set('staff', { id: 's', name: '店長', role: 'owner', tenantId: 'default', readOnly: false } as AuthenticatedStaff); await next() })
  app.route('/', gettingStarted)
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost')
    return app.request(`https://localhost${url.pathname}${url.search}`, init, { DB: f.db } as unknown as Env['Bindings'])
  }
})
afterEach(() => { globalThis.fetch = savedFetch; f.raw.close() })

function check(result: string, active: number, checkedAt: string) {
  f.raw.prepare(`INSERT INTO line_account_connection_checks(id,line_account_id,check_kind,result,webhook_active,checked_by,checked_at,correlation_id,idempotency_key,account_revision)
    SELECT ?,'a','webhook_endpoint',?,?,'s',?,?,?,revision FROM line_accounts WHERE id='a'`).run(checkedAt, result, active, checkedAt, checkedAt, checkedAt)
}

describe.each([...ACCOUNT_STYLES, null])('スタイル %s の接続の確認と並び', (style) => {
  const shown = async () => {
    const response = await api.gettingStarted.get('a', 'v8')
    if (!response.success) throw new Error('読めない')
    return summarizeFirstSteps(buildStepsFromApi(response.data.steps), style)
  }
  beforeEach(() => { if (style) f.raw.prepare(`INSERT INTO account_styles(line_account_id,style,updated_at) VALUES('a',?,'2027-01-01T00:00:00Z')`).run(style) })

  it('つながっている間だけ外し、後から切れたら理由つきで1番に戻す', async () => {
    check('matched', 1, '2027-01-01T00:00:00.000Z')
    const connected = await shown()
    expect(connected.steps.map(step => step.key)).not.toContain('accounts')

    check('mismatched', 1, '2027-01-01T01:00:00.000Z')
    const broken = await shown()
    expect(broken.steps[0]).toMatchObject({ key: 'accounts', ordinal: '1', state: 'stalled', done: false })
    expect(broken.total).toBe(connected.total + 1)
    expect(broken.done).toBe(connected.done)
  })

  it('応答の利用がオフ・停止中・まだ確かめていない時も1番に残す', async () => {
    expect((await shown()).steps[0]).toMatchObject({ key: 'accounts', state: 'unknown' })
    check('matched', 0, '2027-01-01T00:00:00.000Z')
    expect((await shown()).steps[0]).toMatchObject({ key: 'accounts', state: 'stalled' })
    check('matched', 1, '2027-01-01T01:00:00.000Z')
    f.raw.exec(`UPDATE line_accounts SET is_active=0 WHERE id='a'`)
    expect((await shown()).steps[0]).toMatchObject({ key: 'accounts', state: 'stalled' })
  })
})
