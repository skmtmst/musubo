// @vitest-environment happy-dom
import { chooseFavoriteFilter } from '@/test-utils/favorite-filters'
/* 予約台帳 › キャンセル待ちの一覧：状態ごとの読み込み・数の帯・探す・絞る・ページ送り・取り消し（成功・失敗・やり直し・切り替え）・権限・準備中の窓。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:9'
})

const fx = vi.hoisted(() => ({
  look:{waitlistEnabled:true},
  role: 'owner' as string | null,
  account: 'fixture-account',
  listStores: vi.fn(),
  storeContext: vi.fn(),
  listSeatWaitlist: vi.fn(),
  cancelSeatWaitlist: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('@/components/shared/use-customer-look',()=>({useCustomerLook:()=>({look:fx.look,error:''})}))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: { listStores: fx.listStores, storeContext: fx.storeContext, listSeatWaitlist: fx.listSeatWaitlist, cancelSeatWaitlist: fx.cancelSeatWaitlist } }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fx.account, accounts: [] }), useMaybeAccount: () => ({ selectedAccountId: fx.account, accounts: [] }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), usePathname: () => '/restaurant-test/reservations/waitlist', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffRole: () => fx.role }))
vi.mock('@/components/shared/toast', async (importOriginal) => ({ ...await importOriginal<typeof import('@/components/shared/toast')>(), notifyToast: fx.toast }))

import type { StaffMember } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { resetListUrlState } from '@/components/shared/list-url-state'
import SeatWaitlistPage from './seat-waitlist-page'
import { SEAT_WAITLIST_NOTIFY_UNAVAILABLE } from './model'

const STORE = { id: 'fixture-store', organization_id: 'org', name: '見本 店', code: 'S-1', area: null, capacity: 20, timezone: 'Asia/Tokyo', status: 'active', line_status: 'connected', google_status: 'connected', line_account_id: 'fixture-account', line_account_name: null }
const entry = (id: string, status: SeatWaitlistEntry['status'], startsAt: string, extra: Partial<SeatWaitlistEntry> = {}): SeatWaitlistEntry => ({
  id, store_id: STORE.id, starts_at: startsAt, guest_count: 2, customer_name: `見本 ${id}`, status, hold_minutes: 30,
  table_id: null, invited_at: null, hold_expires_at: null, notified_at: null, created_at: '2026-10-01T00:00:00Z', confirmation_revision: 4, ...extra,
})
const ROWS: SeatWaitlistEntry[] = [
  entry('41', 'waiting', '2026-10-01T10:00:00Z', { customer_phone: '090-0000-3101' }),
  entry('42', 'invited', '2026-10-01T10:30:00Z', { guest_count: 4, hold_expires_at: '2026-10-01T05:10:00Z' }),
  entry('43', 'waiting', '2026-10-01T11:00:00Z'),
  entry('44', 'converted', '2026-10-01T01:00:00Z', { guest_count: 3 }),
  entry('45', 'finished', '2026-10-01T02:00:00Z'),
  entry('47', 'converted', '2026-09-30T09:00:00Z'),
  entry('46', 'cancelled', '2026-10-01T11:30:00Z'),
]
let rows = ROWS
const serve = () => fx.listSeatWaitlist.mockImplementation((_account: string, params: { status?: string }) => Promise.resolve({ success: true, data: { waitlist: rows.filter((row) => !params.status || row.status === params.status) } }))
/** 1回の読み込みは状態4つ（待っています・知らせた・予約になった・期限切れ）の問い合わせ。 */
const LOAD = 4

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-01T05:00:00Z'))
  resetListUrlState()
  window.history.replaceState({}, '', '/restaurant-test/reservations/waitlist')
  fx.look={waitlistEnabled:true}
  fx.role = 'owner'
  fx.account = 'fixture-account'
  rows = ROWS
  fx.listStores.mockResolvedValue({ success: true, data: { organization: { id: 'org' }, stores: [STORE] } })
  fx.storeContext.mockResolvedValue({ success: true, data: { selectedStore: { id: STORE.id, name: STORE.name } } })
  serve()
  fx.cancelSeatWaitlist.mockResolvedValue({ success: true, data: { status: 'cancelled' } })
})
afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  vi.useRealTimers()
  vi.resetAllMocks()
})

const table = () => screen.findByRole('table', { name: 'キャンセル待ち' })
const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement
const kpi = (title: string) => within(screen.getByLabelText('キャンセル待ちの数')).getByText(title).closest('[data-kpi-presentation]')?.textContent ?? ''
async function openMenu(name: string) {
  await table()
  fireEvent.click(screen.getByRole('button', { name: `${name}の操作` }))
}
async function openCancel(name = '見本 41さま') {
  await openMenu(name)
  fireEvent.click(await screen.findByRole('menuitem', { name: '取り消す' }))
  return screen.findByRole('alertdialog', { name: 'キャンセル待ちを取り消しますか？' })
}

describe('キャンセル待ちの一覧：読み込みと表示', () => {
  it('選択中の店の待ちを状態ごとに読み、取り消し済みの待ちを出さず、終わっていない待ちを先に並べる', async () => {
    render(<SeatWaitlistPage />)
    const list = await table()
    expect(fx.listSeatWaitlist.mock.calls.map(([account, params]) => [account, params.storeId, params.status])).toEqual([
      ['fixture-account', STORE.id, 'waiting'], ['fixture-account', STORE.id, 'invited'], ['fixture-account', STORE.id, 'converted'], ['fixture-account', STORE.id, 'finished'],
    ])
    const names = within(list).getAllByRole('row').slice(1).map((row) => row.querySelector('td')?.textContent)
    expect(names).toEqual(['見本 41さま', '見本 42さま', '見本 43さま', '見本 45さま', '見本 44さま', '見本 47さま'])
    expect(screen.queryByText('見本 46さま')).toBeNull()
    expect(within(rowOf('見本 41さま')).getByTitle('10/01 19:00')).toBeTruthy()
    expect(rowOf('見本 42さま').textContent).toContain('4名')
    expect(within(rowOf('見本 42さま')).getByText('知らせた（14:10まで）')).toBeTruthy()
    expect(within(rowOf('見本 44さま')).getByText('予約になった')).toBeTruthy()
    expect(within(rowOf('見本 45さま')).getByText('期限切れ')).toBeTruthy()
  })

  it('数の帯は待っている・知らせた・今月の予約になった・今月の期限切れを数える', async () => {
    render(<SeatWaitlistPage />)
    await table()
    expect(kpi('待っている')).toContain('2人')
    expect(kpi('知らせた')).toContain('1人')
    expect(kpi('知らせた')).toContain('返事を待っています')
    expect(kpi('予約になった')).toContain('1人')
    expect(kpi('期限切れ')).toContain('1人')
  })

  it('［空きを知らせる］は待っています の行だけ。手で送る口はまだ無いので、押せない形で理由を出し、準備中の窓も送る口も呼ばない', async () => {
    render(<SeatWaitlistPage />)
    await table()
    expect(within(rowOf('見本 42さま')).queryByRole('button', { name: '空きを知らせる' })).toBeNull()
    expect(within(rowOf('見本 44さま')).queryByRole('button', { name: '空きを知らせる' })).toBeNull()
    const notify = within(rowOf('見本 41さま')).getByRole('button', { name: '空きを知らせる' })
    expect(notify.getAttribute('aria-disabled')).toBe('true')
    fireEvent.focus(notify)
    expect((await screen.findByRole('tooltip')).textContent).toBe(SEAT_WAITLIST_NOTIFY_UNAVAILABLE)
    fireEvent.click(notify)
    expect(screen.queryByRole('dialog', { name: '現在準備中です' })).toBeNull()
    expect(fx.cancelSeatWaitlist).not.toHaveBeenCalled()
  })

  it('終わった待ちの「…」はその日の予約台帳だけ（取り消しは出さない）', async () => {
    render(<SeatWaitlistPage />)
    await openMenu('見本 44さま')
    expect((await screen.findByRole('menuitem', { name: '予約台帳でこの日を見る' })).getAttribute('href')).toBe('/restaurant-test/reservations?date=2026-10-01&store=fixture-store')
    expect(screen.queryByRole('menuitem', { name: '取り消す' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '予約にする' })).toBeNull()
  })

  it('終わっていない待ちの「…」には予約にする（準備中の窓）と取り消す', async () => {
    render(<SeatWaitlistPage />)
    await openMenu('見本 42さま')
    expect(await screen.findByRole('menuitem', { name: '取り消す' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: '予約にする' }))
    expect((await screen.findByRole('dialog', { name: '現在準備中です' })).textContent).toContain('「予約にする」')
    expect(fx.cancelSeatWaitlist).not.toHaveBeenCalled()
  })

  it('名前・電話番号で探し、状態で絞り、0件は絞り込みを外して戻せる', async () => {
    render(<SeatWaitlistPage />)
    await table()
    fireEvent.change(screen.getByRole('searchbox', { name: '名前・電話番号で探す' }), { target: { value: '0000-3101' } })
    await waitFor(() => expect(screen.queryByText('見本 43さま')).toBeNull())
    expect(screen.getByText('見本 41さま')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: '名前・電話番号で探す' }), { target: { value: '' } })
    await screen.findByText('見本 43さま')
    await chooseFavoriteFilter('期限切れ')
    await waitFor(() => expect(screen.queryByText('見本 41さま')).toBeNull())
    expect(screen.getByText('見本 45さま')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: '名前・電話番号で探す' }), { target: { value: '見本 41' } })
    fireEvent.click(await screen.findByRole('button', { name: '絞り込みを外す' }))
    await screen.findByText('見本 41さま')
    expect(screen.getByText('見本 45さま')).toBeTruthy()
  })

  it('20件ずつ出し、ページを送れる', async () => {
    rows = Array.from({ length: 25 }, (_, index) => entry(`w${String(index + 1).padStart(2, '0')}`, 'waiting', new Date(Date.parse('2026-10-01T09:00:00Z') + index * 60_000).toISOString()))
    serve()
    render(<SeatWaitlistPage />)
    const list = await table()
    expect(within(list).getAllByRole('row')).toHaveLength(21)
    expect(screen.getByText(/25\s*件中\s*1〜20\s*件/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'キャンセル待ち' })).getAllByRole('row')).toHaveLength(6))
    expect(screen.getByText('見本 w25さま')).toBeTruthy()
  })

  it('状態の問い合わせが口の上限まで返った時は、入っていない待ちがあることを知らせる', async () => {
    rows = Array.from({ length: 100 }, (_, index) => entry(`m${index}`, 'finished', '2026-09-01T10:00:00Z'))
    serve()
    render(<SeatWaitlistPage />)
    await table()
    expect(screen.getByText(/100件までを出しています/)).toBeTruthy()
  })
})

describe('キャンセル待ちの一覧：取り消し', () => {
  it('取消成功は同じ待ちを開いた時の版で一度送り、読み直して確認窓を閉じる', async () => {
    render(<SeatWaitlistPage />)
    const dialog = await openCancel()
    const before = fx.listSeatWaitlist.mock.calls.length
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す', exact: true }))
    await waitFor(() => expect(fx.listSeatWaitlist.mock.calls.length).toBe(before + LOAD))
    expect(fx.cancelSeatWaitlist).toHaveBeenCalledExactlyOnceWith('fixture-account', '41', 4)
    expect(screen.queryByRole('alertdialog', { name: 'キャンセル待ちを取り消しますか？' })).toBeNull()
    expect(fx.toast).toHaveBeenCalledWith('見本 41さまのキャンセル待ちを取り消しました。')
  })

  it('取消確認に対象アカウント・店舗・環境を示す', async () => {
    render(<SeatWaitlistPage />)
    const dialog = await openCancel()
    expect(dialog.textContent).toContain('LINEアカウント')
    expect(dialog.textContent).toContain('店舗')
    expect(dialog.textContent).toContain('環境')
  })

  it('確認中にアカウントを変えると古い窓から取り消せない', async () => {
    const view = render(<SeatWaitlistPage />)
    const dialog = await openCancel()
    const confirm = within(dialog).getByRole('button', { name: '取り消す', exact: true })
    fx.account = 'other-account'
    view.rerender(<SeatWaitlistPage />)
    fireEvent.click(confirm)
    await act(async () => { await Promise.resolve() })
    expect(fx.cancelSeatWaitlist).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog', { name: 'キャンセル待ちを取り消しますか？' })).toBeNull()
  })

  it('閉じる動きの間に残った古い窓の［取り消す］を押しても、切り替えた後のアカウントへは送らない', async () => {
    // 実際のブラウザは閉じる動き（150ms）の間だけ窓を残し、キーボードでは押せる。その間を再現する。
    const media = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as MediaQueryList)
    try {
      const view = render(<SeatWaitlistPage />)
      const dialog = await openCancel()
      const confirm = within(dialog).getByRole('button', { name: '取り消す', exact: true })
      fx.account = 'other-account'
      view.rerender(<SeatWaitlistPage />)
      // 前提：閉じかけの窓に押し口が残っている（残らないならこの試験は何も確かめていない）。
      expect(confirm.isConnected).toBe(true)
      fireEvent.click(confirm)
      await act(async () => { await Promise.resolve() })
      expect(fx.cancelSeatWaitlist).not.toHaveBeenCalled()
    } finally {
      media.mockRestore()
    }
  })

  it.each(['network', 'conflict409'])('取消の%s失敗を再取得後も示し、確認のやり直しへつなぐ', async (kind) => {
    fx.cancelSeatWaitlist.mockRejectedValueOnce(Object.assign(new Error(kind), { status: kind === 'conflict409' ? 409 : 503 }))
    render(<SeatWaitlistPage />)
    const dialog = await openCancel()
    const before = fx.listSeatWaitlist.mock.calls.length
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す', exact: true }))
    await waitFor(() => expect(fx.listSeatWaitlist.mock.calls.length).toBe(before + LOAD))
    expect(within(dialog).getByRole('alert').textContent).toContain(kind === 'conflict409' ? '状態が変わった' : '通信')
    expect(screen.getByRole('alertdialog', { name: 'キャンセル待ちを取り消しますか？' })).toBeTruthy()
  })

  it('取消と再取得が両方失敗しても、それぞれの理由を残し、読み直しが成功しても取消の理由を消さない', async () => {
    render(<SeatWaitlistPage />)
    const dialog = await openCancel()
    fx.cancelSeatWaitlist.mockRejectedValueOnce(new TypeError('network'))
    fx.listSeatWaitlist.mockRejectedValueOnce(new TypeError('refresh network'))
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す', exact: true }))
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('通信'))
    await screen.findByText('キャンセル待ちを読み込めませんでした。表示は前に読めた内容です。')
    const before = fx.listSeatWaitlist.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    await waitFor(() => expect(fx.listSeatWaitlist.mock.calls.length).toBe(before + LOAD))
    await waitFor(() => expect(screen.queryByText('キャンセル待ちを読み込めませんでした。表示は前に読めた内容です。')).toBeNull())
    expect(within(dialog).getByRole('alert').textContent).toContain('通信')
  })

  it('失敗後に取消をやり直せて、成功時は理由と確認窓を閉じる', async () => {
    fx.cancelSeatWaitlist.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }))
    render(<SeatWaitlistPage />)
    const dialog = await openCancel()
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す', exact: true }))
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('状態が変わった'))
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '取り消す', exact: true }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す', exact: true }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(fx.cancelSeatWaitlist).toHaveBeenCalledTimes(2)
  })
})

describe('キャンセル待ちの一覧：読めない時・権限・店', () => {
  it('初回の読み込み失敗は1つの表示にまとめ、403 は権限の案内を出し、読み直しの連打で同じ問い合わせを重ねない', async () => {
    let resolveRetry!: () => void
    const retry = new Promise<void>((resolve) => { resolveRetry = resolve })
    fx.listSeatWaitlist.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(<SeatWaitlistPage />)
    await screen.findByText('キャンセル待ちを読み込めませんでした')
    expect(screen.getByText(/オーナーか管理者に頼んでください/)).toBeTruthy()
    expect(screen.queryByText('キャンセル待ちを読み込めませんでした。表示は前に読めた内容です。')).toBeNull()
    fx.listSeatWaitlist.mockImplementation((_account: string, params: { status?: string }) => retry.then(() => ({ success: true, data: { waitlist: rows.filter((row) => row.status === params.status) } })))
    const before = fx.listSeatWaitlist.mock.calls.length
    const button = screen.getByRole('button', { name: 'もう一度読み込む' }) as HTMLButtonElement
    fireEvent.click(button)
    await waitFor(() => expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(true))
    fireEvent.click(button)
    expect(fx.listSeatWaitlist.mock.calls.length).toBe(before + LOAD)
    resolveRetry()
    await table()
    expect(screen.queryByText('キャンセル待ちを読み込めませんでした')).toBeNull()
  })

  it('初期取得の通信失敗は［もう一度読み込む］で回復する', async () => {
    fx.listSeatWaitlist.mockRejectedValueOnce(new Error('fixture network'))
    render(<SeatWaitlistPage />)
    const retry = await screen.findByRole('button', { name: 'もう一度読み込む' })
    const before = fx.listSeatWaitlist.mock.calls.length
    fireEvent.click(retry)
    await table()
    expect(screen.getByText('見本 41さま')).toBeTruthy()
    expect(fx.listSeatWaitlist.mock.calls.length).toBe(before + LOAD)
  })

  it('閲覧のみは帯を出し、［空きを知らせる］と取り消しを理由つきの押せない形にする', async () => {
    fx.role = 'viewer'
    rememberStaffIdentity({ id: 'fixture-viewer', tenantId: 'fixture-hq', role: 'viewer' } as StaffMember)
    render(<SeatWaitlistPage />)
    await table()
    expect(screen.getAllByText(/閲覧のみで見ています/).length).toBeGreaterThan(0)
    const notify = within(rowOf('見本 41さま')).getByRole('button', { name: '空きを知らせる' })
    expect(notify.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(notify)
    expect(screen.queryByRole('dialog', { name: '現在準備中です' })).toBeNull()
    await openMenu('見本 41さま')
    const cancel = await screen.findByRole('menuitem', { name: '取り消す' })
    expect(cancel.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(cancel)
    expect(screen.queryByRole('alertdialog', { name: 'キャンセル待ちを取り消しますか？' })).toBeNull()
  })

  it('URL で指定した店が見られる店に無ければ、別の店へ切り替えず待ちも読まない', async () => {
    window.history.replaceState({}, '', '/restaurant-test/reservations/waitlist?store=unknown-store')
    render(<SeatWaitlistPage />)
    await screen.findByText('指定された店舗を確認できません')
    expect(fx.listSeatWaitlist).not.toHaveBeenCalled()
    expect(fx.storeContext).not.toHaveBeenCalled()
  })

  it('URL の店を優先して読む', async () => {
    const other = { ...STORE, id: 'other-store', code: 'S-2' }
    fx.listStores.mockResolvedValue({ success: true, data: { organization: { id: 'org' }, stores: [STORE, other] } })
    window.history.replaceState({}, '', '/restaurant-test/reservations/waitlist?store=other-store')
    render(<SeatWaitlistPage />)
    await waitFor(() => expect(fx.listSeatWaitlist).toHaveBeenCalled())
    expect(new Set(fx.listSeatWaitlist.mock.calls.map(([, params]) => params.storeId))).toEqual(new Set(['other-store']))
  })

  it('選択中の店が無く複数店ある時は推測せずに確認先を案内し、待ちを読まない', async () => {
    const other = { ...STORE, id: 'other-store', code: 'S-2' }
    fx.listStores.mockResolvedValue({ success: true, data: { organization: { id: 'org' }, stores: [STORE, other] } })
    fx.storeContext.mockResolvedValue({ success: true, data: { selectedStore: null } })
    render(<SeatWaitlistPage />)
    expect((await screen.findByRole('link', { name: '店舗の選択を確認する' })).getAttribute('href')).toBe('/settings/booking-media')
    expect(fx.listSeatWaitlist).not.toHaveBeenCalled()
  })
})

it('無効の店でも登録済みを残し、使っていないことと通知継続を示す',async()=>{
 fx.look={waitlistEnabled:false};render(<SeatWaitlistPage/>);await table();
 expect(screen.getByText(/この店では使っていません/)).toBeTruthy();
 expect(screen.getByText('見本 41さま')).toBeTruthy();
});
