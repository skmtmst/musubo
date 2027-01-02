// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VisitStampCardInput, VisitStampSettings } from '@line-crm/shared'
import { Hono } from '../../../../worker/node_modules/hono'
import { groupVisitStamps } from '../../../../worker/src/routes/hq-visit-stamps.js'
import { visitStamps } from '../../../../worker/src/routes/visit-stamps.js'
import { saveGroupCard } from '../../../../worker/src/services/visit-stamp-group.js'
import { prepareGroupStamp } from '../../../../worker/src/services/visit-stamp-group-transfer.js'
import { grantStamps, offerStampReward, saveStampCard, setStampPin, stampWallet, useStampReward as redeemStampReward } from '../../../../worker/src/services/visit-stamps.js'
import { createTestD1, type SqliteD1 } from '../../../../worker/src/test-utils/d1-sqlite.js'
import type { Env } from '../../../../worker/src/worker-env.js'
import type { AuthenticatedStaff } from '../../../../worker/src/middleware/auth/principal/auth.js'

/* 共通カードへ移した人の前のカードの特典を、本物の口とDBからタブの文字まで通す。 */
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [{ id: 'main', name: '本館' }] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'admin' }))
import StampsTab from './stamps-tab'

const settings: VisitStampSettings = { mode: 'visit', amountUnit: 1000, maxPerVisit: 10, firstVisitBonus: 0, expiryBasis: 'none', expiryMonths: null, timezone: 'Asia/Tokyo', slotCount: 10,
  multipliers: [], rankMultipliers: [], stampInterval: { mode: 'none' }, rewards: [{ id: 'five', name: '5個の特典', stamps: 5 }, { id: 'goal', name: 'ゴール', stamps: 10 }] }
const savedFetch = globalThis.fetch
let f: SqliteD1, old: string, calls: string[]

const everything = () => JSON.stringify((f.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'visit_stamp%' ORDER BY name").all() as Array<{ name: string }>)
  .map(({ name }) => [name, f.raw.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]))

beforeEach(async () => {
  f = createTestD1({ foreignKeys: true }); calls = []
  f.raw.exec(`INSERT INTO tenants(id,name) VALUES('a','A');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('main','c1','本館','','','a'),('cafe','c2','カフェ','','','a');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('hq','統括','admin','k1','a');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('m1','musubo-scope:m1:U1','main'),('m2','musubo-scope:m2:U2','main');`)
  await setStampPin(f.db, 'main', 'hq', '1234')
  old = (await saveStampCard(f.db, 'a', { name: '本館のカード', active: true, accountIds: ['main'], expectedVersion: 0, settings, rewardRule: 'milestone' } as VisitStampCardInput)).id
  await grantStamps(f.db, { cardId: old, friendId: 'm1', accountId: 'main', count: 12, reason: '店員の押印', actorId: 'hq', requestId: 'r1', kind: 'manual' })
  await saveGroupCard(f.db, 'a', { name: 'グループ', settings, active: true, expectedVersion: 0, policy: { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 },
    stores: ['main', 'cafe'].map((accountId) => ({ accountId, transferMode: 'move' as const })) })
  await prepareGroupStamp(f.db, 'main', 'm1')
  const app = new Hono<Env>()
  app.use('*', async (c, next) => { c.set('staff', { id: 'hq', name: 'x', role: 'admin', tenantId: 'a', readOnly: false } as AuthenticatedStaff); await next() })
  app.route('/', visitStamps); app.route('/', groupVisitStamps)
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost')
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    return app.request(`https://localhost${url.pathname}${url.search}`, init, { DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' } as unknown as Env['Bindings'])
  }
})
afterEach(() => { cleanup(); globalThis.fetch = savedFetch; f.raw.close() })

const open = async (friendId: string) => {
  const before = everything()
  render(<StampsTab friendId={friendId} accountId="main" />)
  await screen.findByRole('region', { name: 'グループ' })
  await vi.waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
  expect(everything()).toBe(before)
  expect(calls.every((call) => call.startsWith('GET ') && !/\/(current|wallet)$/.test(call))).toBe(true)
}

it('12個から共通カードへ移した人に、前のカードの2特典と共通カードの2個を出し、使い終わると前のカードを出さない', async () => {
  await open('m1')
  const leftover = within(screen.getByRole('region', { name: '本館のカード' }))
  expect(leftover.getByText('5個の特典、ゴール')).toBeTruthy()
  expect(leftover.getByText('期限なし')).toBeTruthy()
  expect(within(screen.getByRole('region', { name: 'グループ' })).getByText('2 / 10')).toBeTruthy()
  cleanup()

  const first = (await stampWallet(f.db, old, 'm1', 'main', undefined, true)).previousCards![0]!
  for (const reward of ['five', 'goal']) {
    const offer = await offerStampReward(f.db, old, 'm1', 'main', reward, `left-${reward}`, first.issuedCardId)
    await redeemStampReward(f.db, offer.id, 'm1', 'main', 'hq', '1234')
  }
  await open('m1')
  expect(screen.queryByRole('region', { name: '本館のカード' })).toBeNull()
})

it('同じ店のほかの人には、前のカードの特典を出さない', async () => {
  await open('m2')
  expect(screen.queryByRole('region', { name: '本館のカード' })).toBeNull()
})
