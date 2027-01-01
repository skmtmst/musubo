// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
})

const fixture = vi.hoisted(() => ({ snapshot: vi.fn(), storeContext: vi.fn(), createMenu: vi.fn(), updateMenu: vi.fn() }))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const fetchApi = vi.hoisted(() => vi.fn())
const nav = vi.hoisted(() => ({ push: vi.fn(), params: new URLSearchParams() }))
vi.mock('@/components/shared/allergy-field', () => ({ default: () => null }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => role.value, canManageRole: (r: string | null) => r === 'owner' || r === 'admin', canAdministerRole: (r: string | null) => r === 'owner' || r === 'admin' }))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi }))
vi.mock('next/navigation', async (load) => ({
  ...(await load<typeof import('next/navigation')>()),
  useRouter: () => ({ push: nav.push, replace: nav.push, back: vi.fn(), prefetch: vi.fn(), refresh: vi.fn(), forward: vi.fn() }),
  useSearchParams: () => nav.params,
  usePathname: () => '/restaurant-test/menu',
}))

import { ApiError } from '@/lib/api/transport/errors'
import MenuPage from './menu'
import MenuEditPage from './edit'
import { snapshotOf } from '../booking-kit/test-data'

const LIST_HEADING = /所要時間が未設定のコースが 2 件あります/
const REASON = '所要時間が未設定のコースは、お客さまの予約画面に出ません。'

/* お客さまの予約画面のコースの候補は「有効でLINEにつながった店の、公開中のコースで、所要時間が1〜1440分」。 */
function snapshotWithEmptyDurations() {
  const data = snapshotOf()
  const [course, alaCarte] = data.menuItems
  data.stores = [data.stores[0], { ...data.stores[0], id: 'store-2', name: '見本 二号店' }]
  data.menuItems = [
    course,
    { ...course, id: 'n1', name: '見本 ランチコース', duration_minutes: null },
    { ...course, id: 'n2', name: '見本 ディナーコース', duration_minutes: null },
    { ...course, id: 'd1', name: '見本 下書きのコース', status: 'draft', duration_minutes: null },
    { ...course, id: 'a1', name: '見本 停止中のコース', status: 'archived', duration_minutes: null },
    { ...alaCarte, id: 'l1', name: '見本 単品', duration_minutes: null },
    { ...course, id: 'z0', name: '見本 0分のコース', duration_minutes: 0 },
    { ...course, id: 'z1', name: '見本 1441分のコース', duration_minutes: 1441 },
    { ...course, id: 'o1', store_id: 'store-2', name: '見本 二号店のコース', duration_minutes: null },
  ]
  return data
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  role.value = verifiedStaffRole('owner')
  nav.params = new URLSearchParams()
  fixture.snapshot.mockResolvedValue({ data: snapshotOf() })
  fixture.storeContext.mockResolvedValue({ data: { selectedStore: null } })
  fixture.createMenu.mockResolvedValue({ success: true })
  fixture.updateMenu.mockResolvedValue({ success: true })
  fetchApi.mockResolvedValue({ success: true })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks() })

describe('メニュー一覧：所要時間が未設定で予約に出ないコースの案内', () => {
  it('選んだ店の公開中のコースのうち、所要時間が空のものだけを数えて編集へ案内する', async () => {
    fixture.snapshot.mockResolvedValue({ data: snapshotWithEmptyDurations() })
    render(<MenuPage />)
    const heading = await screen.findByText(LIST_HEADING)
    const notice = heading.closest('[data-design-part="notice"]') as HTMLElement
    expect(notice.getAttribute('data-tone')).toBe('warn')
    expect(notice.textContent).toContain('お客さまの予約画面には、所要時間を設定したコースだけが出ます。')
    fireEvent.click(within(notice).getByRole('button', { name: '所要時間を設定する' }))
    expect(nav.push).toHaveBeenCalledWith('/restaurant-test/menu/edit?id=n1')
  })

  it('所要時間が空のコースの行は「未設定」、単品は「—」のまま', async () => {
    fixture.snapshot.mockResolvedValue({ data: snapshotWithEmptyDurations() })
    render(<MenuPage />)
    await screen.findByText(LIST_HEADING)
    for (const name of ['見本 ランチコース', '見本 下書きのコース', '見本 停止中のコース']) {
      expect(durationCell(screen.getByRole('row', { name: new RegExp(name) })).textContent).toBe('未設定')
    }
    expect(durationCell(screen.getByRole('row', { name: /見本 単品/ })).textContent).toBe('—')
  })

  it('アレルギーが登録されていない行は「なし」ではなく「未設定」（12/21 健太の2回目の点検）', async () => {
    fixture.snapshot.mockResolvedValue({ data: snapshotWithEmptyDurations() })
    render(<MenuPage />)
    await screen.findByText(LIST_HEADING)
    const row = screen.getByRole('row', { name: /見本 単品/ })
    expect(within(row).getAllByRole('cell')[5].textContent).toBe('未設定')
    expect(within(row).queryByText('なし')).toBeNull()
  })

  it('対象が0件なら案内を出さない', async () => {
    render(<MenuPage />)
    await screen.findByText('メニュー一覧')
    expect(screen.queryByText(/所要時間が未設定のコースが/)).toBeNull()
    expect(screen.queryByRole('button', { name: '所要時間を設定する' })).toBeNull()
  })

  it.each([
    ['止めている店', { status: 'paused' as const }],
    ['LINE公式アカウントにつながっていない店', { line_account_id: null }],
  ])('%sのコースは所要時間を入れても予約に出ないので数えない', async (_label, storePatch) => {
    const data = snapshotWithEmptyDurations()
    data.stores = data.stores.map(store => ({ ...store, ...storePatch }))
    fixture.snapshot.mockResolvedValue({ data })
    render(<MenuPage />)
    await screen.findByText('メニュー一覧')
    expect(screen.queryByText(/所要時間が未設定のコースが/)).toBeNull()
  })

  it('閲覧のみでも件数は読めるが、編集へ進むボタンは押せない', async () => {
    role.value = verifiedStaffRole('viewer')
    fixture.snapshot.mockResolvedValue({ data: snapshotWithEmptyDurations() })
    render(<MenuPage />)
    const notice = (await screen.findByText(LIST_HEADING)).closest('[data-design-part="notice"]') as HTMLElement
    const button = within(notice).getByRole('button', { name: '所要時間を設定する' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(nav.push).not.toHaveBeenCalled()
  })
})

describe('コース・単品の編集：所要時間が無いと予約に出ない理由', () => {
  function withEmptyDuration() {
    const data = snapshotOf()
    data.menuItems = data.menuItems.map(item => item.id === 'm1' ? { ...item, duration_minutes: null } : item)
    return data
  }

  it('所要時間が空でも保存を押せ、欄を示して保存せず、所要時間を選ぶと保存できる', async () => {
    fixture.snapshot.mockResolvedValue({ data: withEmptyDuration() })
    nav.params = new URLSearchParams('id=m1')
    render(<MenuEditPage />)
    const reason = await screen.findByText(REASON)
    expect(reason.closest('[data-design-part="notice"]')?.getAttribute('data-tone')).toBe('warn')
    // 不足を確認する操作は押せるが、必須の所要時間を入れるまでは保存しない。
    const save = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    expect(fixture.updateMenu).not.toHaveBeenCalled()
    expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。所要時間を入れてください。')
    expect(screen.getByRole('button', { name: '所要時間' }).getAttribute('aria-invalid')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '所要時間' }))
    fireEvent.click(within(screen.getByRole('option', { name: '2時間（120分）' })).getByRole('button'))
    expect(screen.queryByText(REASON)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fixture.updateMenu).toHaveBeenCalledWith('account-1', 'm1', expect.objectContaining({ durationMinutes: 120, expectedVersion: 1 })))
  })

  it('所要時間があるコースと単品では注意を出さない', async () => {
    nav.params = new URLSearchParams('id=m1')
    const { unmount } = render(<MenuEditPage />)
    await screen.findByLabelText('メニュー名')
    expect(screen.queryByText(REASON)).toBeNull()
    unmount()
    nav.params = new URLSearchParams('id=m2')
    render(<MenuEditPage />)
    await screen.findByLabelText('メニュー名')
    expect(screen.queryByText(REASON)).toBeNull()
  })

  it('新しいコースは所要時間を選ぶまで注意を出し、単品に切り替えると消える', async () => {
    nav.params = new URLSearchParams('store=store-1')
    render(<MenuEditPage />)
    expect(await screen.findByText(REASON)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '種類' }))
    fireEvent.click(within(screen.getByRole('option', { name: '単品' })).getByRole('button'))
    expect(screen.queryByText(REASON)).toBeNull()
  })

  it('種類・保存する状態・出す時間帯は必須で、空の出す時間帯はランチ・ディナーとして保存する', async () => {
    fixture.snapshot.mockResolvedValue({ data: { ...withEmptyDuration(), menuItems: withEmptyDuration().menuItems.map((item) => ({ ...item, duration_minutes: 90, service_periods_json: '[]' })) } })
    nav.params = new URLSearchParams('id=m1')
    render(<MenuEditPage />)
    const name = await screen.findByLabelText('メニュー名')
    for (const label of ['種類', '提供時間']) expect(screen.getByRole('button', { name: label }).closest('[data-form-requirement]')?.getAttribute('data-form-requirement')).toBe('required')
    expect(screen.getByRole('button', { name: '提供時間' }).textContent).toContain('ランチ・ディナー')
    fireEvent.change(name, { target: { value: '名前を直したコース' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fixture.updateMenu).toHaveBeenCalledWith('account-1', 'm1', expect.objectContaining({ servicePeriods: ['lunch', 'dinner'] })))
  })

  it('閲覧のみでも理由と「未設定」を読めて、入力は出ず、保存は理由つきで押せない', async () => {
    role.value = verifiedStaffRole('staff')
    fixture.snapshot.mockResolvedValue({ data: withEmptyDuration() })
    nav.params = new URLSearchParams('id=m1')
    render(<MenuEditPage />)
    expect(await screen.findByText(REASON)).toBeTruthy()
    expect(screen.getByText('所要時間', { selector: 'dt' }).nextElementSibling?.textContent).toBe('未設定')
    const saveLocked = screen.getByRole('button', { name: /保存/ })
    expect(saveLocked.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.click(saveLocked)
    expect(screen.queryByRole('button', { name: '所要時間' })).toBeNull()
    expect(fixture.updateMenu).not.toHaveBeenCalled()
  })

  it('保存がほかの人とぶつかっても、選んだ所要時間を残して理由の注意を戻さない', async () => {
    fixture.snapshot.mockResolvedValue({ data: withEmptyDuration() })
    fixture.updateMenu.mockRejectedValueOnce(new ApiError(409, '変更されました', 'menu_confirmation_conflict'))
    nav.params = new URLSearchParams('id=m1')
    render(<MenuEditPage />)
    expect(await screen.findByText(REASON)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '所要時間' }))
    fireEvent.click(within(screen.getByRole('option', { name: '1時間30分（90分）' })).getByRole('button'))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(await screen.findByText('ほかの人が変更しました。最新を読み込むと入力は消えます。')).toBeTruthy()
    expect(fixture.updateMenu).toHaveBeenCalledWith('account-1', 'm1', expect.objectContaining({ durationMinutes: 90, expectedVersion: 1 }))
    expect(screen.getByRole('button', { name: '所要時間' }).textContent).toContain('1時間30分（90分）')
    expect(screen.queryByText(REASON)).toBeNull()
    expect(nav.push).not.toHaveBeenCalled()
  })
})

/** 所要時間の列（メニュー・種類・価格・提供時間の次）。アレルギーの列も「未設定」を出すので列で見分ける。 */
function durationCell(row: HTMLElement) { return within(row).getAllByRole('cell')[4] }
