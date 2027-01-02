// @vitest-environment happy-dom
/* 入口の詳細と「共通」で見せる決まり。右の欄での保存・公開と、見る人の権限を確かめる。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const net = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), saveDraft: vi.fn(), publish: vi.fn(), validate: vi.fn(), conflicts: vi.fn(), test: vi.fn(), push: vi.fn(), saveEntry: vi.fn(), role: 'owner', access: true }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: net.push, replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => '/inflow-links/common', useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [{ id: 'account-a', name: '本店' }], loading: false }) }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => net.role }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => net.access }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, entryRoutes: { ...actual.api.entryRoutes, update: net.saveEntry }, friendAddRules: { ...actual.api.friendAddRules, list: net.list, get: net.get, saveDraft: net.saveDraft, publish: net.publish, validate: net.validate, conflicts: net.conflicts, test: net.test } } }
})
import { ApiError } from '@/lib/api'
import EntryCommonV8 from './common'
import RouteSettingsForm from '@/v8/inflow-links/detail-form'
import type { EntryRoute } from '@line-crm/shared'
import { EntryRulesSection } from './entry-rules-section'
import { useEntryRules } from './use-entry-rules'

const rule = (id: string, next: Record<string, unknown> = {}, definition: Record<string, unknown> = {}) => ({
  id, accountId: 'account-a', friendKind: 'first_time', name: id, folderName: null, priority: 1, isFallback: false, status: 'published', version: 3,
  versionId: 'v1', versionNumber: 1, versionStatus: 'published', lastTestStatus: null, lastTestedAt: null, publishedAt: null, matchedLast7Days: 0,
  routeNames: [], scenarioName: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...next,
  definition: { routeIds: [], allRoutes: false, scenarioId: null, messageType: 'text', messageText: `${id}のあいさつ`, timing: 'immediate', actions: [], friendCondition: '', activeFrom: null, activeUntil: null, weekdays: [], timeWindows: [], resendSuppressionHours: null, ...definition },
})
const options = { routes: [{ id: 'insta', name: 'インスタ', kind: 'QR' }, { id: 'poster', name: '店頭ポスター', kind: 'QR' }], scenarios: [], tags: [], folders: [] }
const shared = rule('共有の決まり', {}, { routeIds: ['insta', 'poster'] })
const common = rule('共通の決まり', { priority: 5 }, { allRoutes: true })
const paused = rule('夏の下書き', { status: 'draft', priority: 2 }, { routeIds: ['insta'] })
const back = rule('おかえり', { friendKind: 'returning' }, { allRoutes: true, returningMode: 'same' })
let stored: ReturnType<typeof rule>[]

function Entry({ entryId = 'insta', runsCommon = true }: { entryId?: string | null; runsCommon?: boolean }) {
  return <EntryRulesSection entryId={entryId} runsCommon={runsCommon} rules={useEntryRules('account-a')} />
}
const panel = () => screen.getByRole('dialog')
const press = (name: string | RegExp, root: HTMLElement = document.body) => act(async () => { fireEvent.click(within(root).getByRole('button', { name })) })
const openResend = async (name: string) => {
  await press('同じ人に何度も送らないを変更する')
  await press(`はじめての人の「${name}」を変更する`)
  await within(await screen.findByRole('dialog')).findByRole('button', { name: /次へ：確かめる/ })
}

beforeEach(() => {
  forgetStaffIdentity()
  document.documentElement.dataset.theme = 'v8'
  net.role = 'owner'; net.access = true
  stored = [shared, common, paused, back]
  for (const mock of [net.list, net.get, net.saveDraft, net.publish, net.validate, net.conflicts, net.test, net.push, net.saveEntry]) mock.mockReset()
  net.list.mockImplementation(async (_account: string, kind: string) => ({ success: true, data: { items: stored.filter((item) => item.friendKind === kind), options, nextCursor: null } }))
  net.get.mockImplementation(async (_account: string, id: string) => ({ success: true, data: { rule: stored.find((item) => item.id === id), options } }))
  net.saveDraft.mockImplementation(async (id: string) => {
    stored = stored.map((item) => item.id === id ? { ...item, status: 'draft', version: item.version + 1 } : item)
    return { success: true, data: { id, version: 4 } }
  })
  net.validate.mockResolvedValue({ success: true, data: { checks: [] } })
  net.conflicts.mockResolvedValue({ success: true, data: { rules: [], conflicts: [] } })
  net.test.mockResolvedValue({ success: true, data: { matched: true, checks: [], summary: '', reasons: [] } })
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-theme') })

describe('入口に効く決まり', () => {
  it('動く順に並べ、ほかの入口と共有している物はそう知らせる', async () => {
    const { container } = render(<Entry />)
    await waitFor(() => expect([...container.querySelectorAll('[data-rule-id]')].map((item) => item.getAttribute('data-rule-id'))).toEqual(['共有の決まり', '共通の決まり', 'おかえり']))
    expect(container.querySelector('[data-rule-id="共有の決まり"]')?.textContent).toContain('店頭ポスターと同じ設定です。変えると全部に効きます。')
    expect(container.querySelector('[data-rule-id="共通の決まり"]')?.textContent).toContain('変えると全部の入口に効きます')
  })
  it('下書きで止まっている決まりを隠さず、確かめて有効にする画面へ渡す', async () => {
    const { container } = render(<Entry />)
    await waitFor(() => expect(container.querySelector('[data-paused-rule-id="夏の下書き"]')).toBeTruthy())
    await press('「夏の下書き」を確かめて有効にする')
    expect(net.push).toHaveBeenCalledWith(`/inflow-links/common/rules?view=edit&id=${encodeURIComponent('夏の下書き')}&step=preview`)
  })
  it('共通を届けない入口では、決まりが動かないと知らせる', async () => {
    render(<Entry runsCommon={false} />)
    expect(await screen.findByText(/下の決まりは、この入口では動きません/)).toBeTruthy()
  })
  it('読めない時は「決まりがない」と見せず、読み直せる', async () => {
    net.list.mockRejectedValue(new Error('offline'))
    render(<Entry />)
    expect(await screen.findByText('決まりを読み込めませんでした')).toBeTruthy()
    expect(screen.queryByText(/有効な決まりがありません/)).toBeNull()
  })
  it('片方だけ読めた時も、読めた分を全部のように見せない', async () => {
    net.list.mockImplementation(async (_account: string, kind: string) => kind === 'returning' ? { success: false, error: 'x' } : { success: true, data: { items: [shared], options, nextCursor: null } })
    const { container } = render(<Entry />)
    expect(await screen.findByText('決まりを読み込めませんでした')).toBeTruthy()
    expect(container.querySelector('[data-rule-id]')).toBeNull()
  })
  it('機能がオフの時は、オフの間も届くことを伝える', async () => {
    net.list.mockRejectedValue(new ApiError(403, 'off', 'FEATURE_DISABLED'))
    render(<Entry />)
    expect(await screen.findByText(/有効にしてある決まりは、オフの間も届きます/)).toBeTruthy()
  })
  it('決まりの権限が無い人には読みに行かず、付けてもらう先を伝える', async () => {
    net.access = false
    render(<Entry />)
    expect(await screen.findByText(/詳しい決まりを見る権限がありません/)).toBeTruthy()
    expect(net.list).not.toHaveBeenCalled()
  })
  it('閲覧のみの人には、変える操作を押せない形で出す', async () => {
    net.role = 'staff'
    const { container } = render(<Entry />)
    await waitFor(() => expect(container.querySelector('[data-rule-id]')).toBeTruthy())
    const change = screen.getByRole('button', { name: '同じ人に何度も送らないを変更する' })
    fireEvent.click(change)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: '「夏の下書き」を見る' })).toBeTruthy()
  })
})

describe('右の欄で1つの決まりを変える', () => {
  it('どの決まりを変えるかを選ばせ、共有と、保存で止まることを先に知らせる', async () => {
    render(<Entry />)
    await screen.findByText(/店頭ポスターと同じ設定です/)
    await openResend('共有の決まり')
    expect(panel().textContent).toContain('店頭ポスターと同じ設定です。変えると全部に効きます。')
    expect(panel().textContent).toContain('「有効にする」を押すまで、直す前の内容も届きません。')
    expect(net.saveDraft).not.toHaveBeenCalled()
  })
  it('下書きの保存だけ成功した時は、何が保存できて何が残ったかを出し、有効にする所だけやり直せる', async () => {
    render(<Entry />)
    await screen.findByText(/店頭ポスターと同じ設定です/)
    await openResend('共有の決まり')
    await act(async () => { fireEvent.click(within(panel()).getByRole('switch', { name: '同じ人に何度も送らない' })) })
    await press(/次へ：確かめる/, panel())
    expect(net.saveDraft).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(panel().textContent).toContain('この決まりは、いま動いていません。'))
    await press('有効にする', panel())
    expect(panel().textContent).toContain('まだ有効にできません。テストで判定がまだ通っていません。')
    expect(net.publish).not.toHaveBeenCalled()
    await press('テストする（送らずに判定）', panel())
    net.publish.mockResolvedValueOnce({ success: false, error: 'x' }).mockResolvedValueOnce({ success: true, data: {} })
    await press('有効にする', panel())
    expect(panel().textContent).toContain('変更は下書きに保存できています。有効にするところだけできませんでした。')
    await press('有効にする', panel())
    expect(net.publish).toHaveBeenCalledTimes(2)
    expect(net.saveDraft).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('入口の設定と決まりは別々に保存される', () => {
  const route = {
    id: 'insta', refCode: 'insta', urlSlug: 'insta', name: 'インスタ', genre: null, poolId: null, tagId: null, scenarioId: null, introTemplateId: null,
    couponEnabled: false, couponAssetId: null, couponAudience: 'new_friends', runAccountFriendAddScenarios: true, redirectUrl: null,
    isActive: true, lineAccountId: 'account-a', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
  } as EntryRoute
  it('決まりを保存したあと入口の保存だけ失敗した時は、残った方を伝えて入力を残し、そこだけやり直せる', async () => {
    render(<RouteSettingsForm route={route} candidates={{ pools: [], scenarios: [], templates: [], tags: [] }} candidatesStatus="ready" onRetryCandidates={() => {}}
      folderNames={[]} accountName="本店" accountId="account-a" canEdit onRouteChange={() => {}} />)
    await screen.findByText(/店頭ポスターと同じ設定です/)
    fireEvent.change(document.getElementById('route-name')!, { target: { value: 'インスタ（夏）' } })
    await openResend('共有の決まり')
    await act(async () => { fireEvent.click(within(panel()).getByRole('switch', { name: '同じ人に何度も送らない' })) })
    await press('下書きを保存', panel())
    expect(net.saveDraft).toHaveBeenCalledTimes(1)
    await press('キャンセル', panel())
    net.saveEntry.mockResolvedValueOnce({ success: false, error: '保存できませんでした。' })
    await press('保存する')
    const alert = screen.getAllByRole('alert').map((item) => item.textContent).join('')
    expect(alert).toContain('詳しい決まりの変更は保存できています。残っているのは、この入口の設定だけです。')
    expect((document.getElementById('route-name') as HTMLInputElement).value).toBe('インスタ（夏）')
    net.saveEntry.mockResolvedValueOnce({ success: true, data: { ...route, name: 'インスタ（夏）' } })
    await press('保存する')
    expect(net.saveEntry).toHaveBeenCalledTimes(2)
    expect(net.saveDraft).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/残っているのは/)).toBeNull()
  })
})

describe('共通（どこから追加しても）', () => {
  it('どこから追加しても届く物と、共通の決まりだけを見せる', async () => {
    const { container } = render(<EntryCommonV8 />)
    await waitFor(() => expect([...container.querySelectorAll('[data-rule-id]')].map((item) => item.getAttribute('data-rule-id'))).toEqual(['共通の決まり', 'おかえり']))
    expect(container.textContent).toContain('はじめての人に届くもの：あいさつ「共通の決まりのあいさつ」')
    expect(container.textContent).toContain('戻ってきた人に届くもの：あいさつ「おかえりのあいさつ」')
  })
})
