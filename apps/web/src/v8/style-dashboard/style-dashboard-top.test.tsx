// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StaffMember, StyleSchedule, StyleSnapshot } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { api } from '@/lib/api'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { reservationBoardApi } from '@/lib/api/helpers/reservation-board'
import { reservation, snapshotOf, store } from '@/v8/restaurant/booking-kit/test-data'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

const state = vi.hoisted(() => ({ account: 'a', role: 'admin', search: '', replace: vi.fn(), push: vi.fn(), get: vi.fn(), save: vi.fn(), reset: vi.fn(), summary: vi.fn(), analytics: vi.fn(), schedule: vi.fn(), warnings: vi.fn(), items: vi.fn() }))
const tabStore = vi.hoisted(() => ({ ready: false, store: { id: 'store-1', name: '本店' } }))
const firstRun = vi.hoisted(() => ({ status: 'ready' as 'ready' | 'loading', steps: [] as unknown[], watch: vi.fn(), enabled: [] as boolean[], notices: undefined as {message:string;href:string}[]|undefined, progressSteps: {} as Record<string, {complete: boolean | null}> }))
vi.mock('@/v8/onboarding/public/use-first-run/index', () => ({ useFirstRun: (_account: string, enabled: boolean, watch: boolean) => { firstRun.watch(watch); firstRun.enabled.push(enabled); return { status: firstRun.status, steps: firstRun.steps, firstRun: null, starter: null, error: null, reload: vi.fn(), watchExpired: false, rewatch: vi.fn() } } }))
vi.mock('@/v8/onboarding/public/style-setup-progress/index', () => ({ useStyleSetupProgress: (_id: string, style: string) => ({ progress: { style, steps: firstRun.progressSteps, notices: firstRun.notices }, reload: vi.fn() }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: state.push, replace: state.replace }), usePathname: () => '/', useSearchParams: () => new URLSearchParams(state.search) }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: state.account, selectedAccount: { channelId: state.account, basicId: '@same-store', displayName: '同じ店' } }) }))
vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffRole: () => state.role }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/v8/restaurant/dashboard/public/use-store-today/index', () => ({ useStoreToday: () => tabStore.ready ? { store: tabStore.store, loading: false, settled: true, error: null, reload: vi.fn() } : ({}) }))
vi.mock('@/components/shared/preparing-dialog', () => ({ PREPARING_TITLE: 'preparing', PREPARING_WORD: '準備中', usePreparingDialog: () => ({ open: vi.fn(), dialog: null }) }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { summary: state.summary, analytics: state.analytics, schedule: state.schedule, get: state.get, saveCards: state.save, resetCards: state.reset, warnings: state.warnings, starterItems: state.items, starterSet: vi.fn().mockResolvedValue({ success: true, data: { definition: { items: [] } } }) } }))
vi.mock('@/lib/api', async importOriginal => { const actual = await importOriginal<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, gettingStarted: { ...actual.api.gettingStarted, guide: { get: vi.fn(async () => ({ success: true, data: { phase: 'idle', stepKey: null, procedureIndex: 1 } })), save: vi.fn(async () => ({ success: true })) } }, entryRoutes: { ...actual.api.entryRoutes, list: vi.fn().mockResolvedValue({ success: true, data: [] }) } }, bookingApi: { ...actual.bookingApi, getPaymentConfig: vi.fn().mockResolvedValue({ data: {} }) } } })

vi.mock('@/components/dashboard/qr-dialog', () => ({ default: ({ open }: { open: boolean }) => open ? <div role="dialog" aria-label="友だち追加のQRコード" /> : null }))

import StyleDashboard from './style-dashboard'
import { buildStepsFromApi } from '@/v8/settings/getting-started/steps'
import { firstRunPopupDismissedKey } from '@/v8/dashboard/first-run-popup'

const metric = (value: number, unit = '件') => ({ value, status: 'available' as const, unit, formula: '選択した期間の実集計' })
const snapshot: StyleSnapshot = { style: 'restaurant', from: '2026-10-29T15:00:00Z', to: '2026-10-30T15:00:00Z', timeZone: 'Asia/Tokyo', asOf: '2026-10-30T05:00:00Z', dateBasis: 'visit', range: 'today', metrics: { bookings: metric(4), guests: metric(23, '人'), firstTime: metric(2), regular: metric(3), unseated: metric(1), mediaCloseTasks: metric(2), attention: metric(3), freeTables: metric(5, '卓'), noShowRate: metric(0.05, '%') }, previous: {}, items: [], newBookings: [], resultId: 'real' }
const schedule: StyleSchedule = { style: 'restaurant', from: snapshot.from, to: snapshot.to, timeZone: snapshot.timeZone, asOf: snapshot.asOf, range: 'today', display: 'list', calendarView: 'day', entries: [], columns: [], days: [], closures: [], availability: { status: 'available', reason: null, resources: [], slots: [], closedDates: [] } }

beforeEach(() => {
  tabStore.ready = false
  flushListUrlState()
  forgetSessionSnapshot()
  firstRun.enabled.length = 0
  vi.clearAllMocks()
  /* ここは上の段と使い方の窓だけを見る。初回ポップアップ（枠02）は閉じた後の状態にして重ねない。 */
  for (const id of ['a', 'b']) localStorage.setItem(firstRunPopupDismissedKey(id), '1')
  state.role = 'admin'
  state.search = ''
  firstRun.notices = undefined
  firstRun.progressSteps = {}
  firstRun.status = 'ready'
  firstRun.steps = buildStepsFromApi(['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'].map(key => ({ key, state: 'todo', href: '/getting-started', reason: null })) as Parameters<typeof buildStepsFromApi>[0])
  state.account = 'a'
  state.get.mockResolvedValue({ success: true, data: { style: 'restaurant', styleSelected: true, answers: { image: { mode: 'configured', value: 'simple' } }, cards: [], version: 2, metricIds: ['bookings', 'attention', 'freeTables', 'noShowRate', 'newBookings'] } })
  state.warnings.mockResolvedValue({ success: true, data: { count: 0, items: [] } })
  state.items.mockResolvedValue({ success: true, data: { items: [{ target_id: 'notice', kind: 'automation', is_sample: 1, status: 'draft', draftRevision: 'draft' }, { target_id: 'menu', kind: 'rich_menu', is_sample: 1, status: 'draft', draftRevision: null }] } })
  state.summary.mockResolvedValue({ data: snapshot })
  state.schedule.mockResolvedValue({ success: true, data: schedule })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); flushListUrlState(); forgetSessionSnapshot(); localStorage.clear(); sessionStorage.clear() })

it('サロンの分析は指定期間の集計を示し、今日の速報は通常タブで読める', async () => {
  state.search = 'tab=analytics'
  state.get.mockResolvedValue({ success: true, data: { style: 'salon', styleSelected: true, answers: {}, cards: [], version: 2 } })
  state.analytics.mockResolvedValue({ success: true, data: { ...snapshot, style: 'salon', analytics: { periodMetrics: { bookings: metric(31) } } } })
  const { rerender } = render(<StyleDashboard style="salon" />)
  const periodBookings = await screen.findByLabelText('予約数')
  expect(within(periodBookings).getByText('31')).toBeTruthy()
  expect(screen.queryByText('今日の予約')).toBeNull()
  expect(screen.getAllByLabelText('次回予約率')).toHaveLength(1)

  state.search = ''
  rerender(<StyleDashboard style="salon" />)
  expect(await screen.findByText('今日の予約')).toBeTruthy()
})

it('上の段を軽くするため読み直しは文字の押し口にする', async () => {
  render(<StyleDashboard style="restaurant" />)
  const reload = await screen.findByRole('button', { name: '読み直す' })
  expect(reload.getAttribute('data-variant')).toBe('text')
})

it('二つのカードは何を畳むかを読み上げで区別でき、それぞれ独立して開閉する', async () => {
  localStorage.setItem('lh:v8:first-steps-folded:a', '0')
  render(<StyleDashboard style="restaurant" />)
  const first = await screen.findByRole('button', { name: 'はじめにやることを畳む' })
  const today = await screen.findByRole('button', { name: '今日の確認を畳む' })
  expect(first.textContent).toContain('畳む')
  expect(today.textContent).toContain('畳む')
  fireEvent.click(first)
  expect(screen.getByRole('button', { name: 'はじめにやることを開く' }).getAttribute('aria-expanded')).toBe('false')
  expect(today.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(today)
  expect(screen.getByRole('button', { name: '今日の確認を開く' }).getAttribute('aria-expanded')).toBe('false')
})

it('飲食のカードとポップアップの両方に、今のスタイルとスタイルの入口を出す', async () => {
  localStorage.removeItem(firstRunPopupDismissedKey('a'))
  render(<StyleDashboard style="restaurant" />)
  const popup = await screen.findByRole('dialog', { name: 'はじめの設定を始めましょう' })
  expect((await within(popup).findByRole('link', { name: 'スタイルを変更する' })).getAttribute('href')).toBe('/?setup=0&setupReturn=dashboard')
  const card = (await screen.findByRole('heading', { name: 'はじめにやること' })).closest('section') as HTMLElement
  const link = within(card).getByRole('link', { name: 'スタイルを変更する' })
  expect(link.closest('[data-style-change-entry]')?.textContent).toBe('使い方：飲食店スタイルを変更する')
})

it('探す欄は正の包みで220pxの幅を保つ', async () => {
  // 飲食の初期は盤なので、一覧の探す欄を見るために一覧を指定して開く。
  state.search = 'view=list'
  render(<StyleDashboard style="restaurant" />)
  const input = await screen.findByPlaceholderText('名前・タグ・メモで探す')
  expect(input.closest('[data-toolbar-layout]')).toBeNull()
  expect((input.closest('[data-toolbar-search]') as HTMLElement).style.getPropertyValue('--list-search-width')).toBe('220px')
})

it('数の帯の対応待ちの補足は1行に収まる短さにする', async () => {
  render(<StyleDashboard style="restaurant" />)
  expect(await screen.findByText('未配席 1・枠閉じ 2')).toBeTruthy()
  expect(screen.queryByText(/枠を閉じる/)).toBeNull()
})

it('飲食は初期設定の取得中に数字を先に見せず、案内と一緒に出す', async () => {
  let release!: (value: unknown) => void
  state.items.mockReturnValue(new Promise(resolve => { release = resolve }))
  const view = render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(state.summary).toHaveBeenCalled())
  await waitFor(() => expect(state.items).toHaveBeenCalled())
  const kpi = await screen.findByText('未配席 1・枠閉じ 2')
  expect(kpi.closest('[data-pending="true"][aria-hidden="true"][inert]')).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'はじめにやること' })).toBeNull()
  await act(async () => { release({ success: true, data: { items: [] } }) })
  expect(await screen.findByRole('heading', { name: 'はじめにやること' })).toBeTruthy()
  expect(await screen.findByText('未配席 1・枠閉じ 2')).toBeTruthy()
  expect(view.container.querySelector('[data-pending="true"]')).toBeNull()
})

it('飲食は最初の案内の取得中に数字を先に見せず、案内と一緒に出す', async () => {
  firstRun.status = 'loading'
  const view = render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(state.summary).toHaveBeenCalled())
  const kpi = await screen.findByText('未配席 1・枠閉じ 2')
  expect(kpi.closest('[data-pending="true"][aria-hidden="true"][inert]')).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'はじめにやること' })).toBeNull()
  firstRun.status = 'ready'
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(await screen.findByRole('heading', { name: 'はじめにやること' })).toBeTruthy()
  expect(await screen.findByText('未配席 1・枠閉じ 2')).toBeTruthy()
  expect(view.container.querySelector('[data-pending="true"]')).toBeNull()
})

it('前に開いた人は、案内の答えが遅くても同じ高さの場所を空けて数字を先に見せ、別の人・別の窓の幅では待つ', async () => {
  const person = (id: string) => ({ id, role: 'admin', permissionKeys: [] }) as unknown as StaffMember
  const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this.querySelector('#first-steps-list') || this.id === 'first-steps-list' ? { top: 100, bottom: 164 } : { top: 100, bottom: 100 }) as DOMRect
  })
  const width = window.innerWidth
  try {
    rememberStaffIdentity(person('staff-a'))
    const first = render(<StyleDashboard style="restaurant" />)
    await screen.findByRole('heading', { name: 'はじめにやること' })
    await waitFor(() => expect(Object.keys(localStorage).some((key) => key.includes('dashboard-intro:'))).toBe(true), { timeout: 2000 })
    first.unmount()

    firstRun.status = 'loading'
    rememberStaffIdentity(person('staff-a'))
    const again = render(<StyleDashboard style="restaurant" />)
    const kpi = await screen.findByText('未配席 1・枠閉じ 2')
    expect(kpi.closest('[data-pending="true"]')).toBeNull()
    expect((again.container.querySelector('[data-intro-slot="waiting"]') as HTMLElement).style.height).toBe('64px')
    firstRun.status = 'ready'
    again.rerender(<StyleDashboard style="restaurant" />)
    expect(await screen.findByRole('heading', { name: 'はじめにやること' })).toBeTruthy()
    expect(again.container.querySelector('[data-intro-slot="waiting"]')).toBeNull()
    // 一度決まった案内は、読み直しの間も外さない。
    firstRun.status = 'loading'
    again.rerender(<StyleDashboard style="restaurant" />)
    expect(again.container.querySelector('[data-intro-slot="waiting"]')).toBeNull()
    again.unmount()

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width - 200 })
    rememberStaffIdentity(person('staff-a'))
    const narrow = render(<StyleDashboard style="restaurant" />)
    expect((await screen.findByText('未配席 1・枠閉じ 2')).closest('[data-pending="true"]')).not.toBeNull()
    narrow.unmount()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })

    rememberStaffIdentity(person('staff-b'))
    render(<StyleDashboard style="restaurant" />)
    expect((await screen.findByText('未配席 1・枠閉じ 2')).closest('[data-pending="true"]')).not.toBeNull()
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    box.mockRestore()
    forgetStaffIdentity()
  }
})

it('サロンの対応待ちの補足も1行に収まる短さにする', async () => {
  render(<StyleDashboard style="salon" />)
  expect(await screen.findByText('承認待ち・来店未記録')).toBeTruthy()
})

it.each(['restaurant', 'salon', 'consult', 'lesson'] as const)('%sの専用画面も共通の手順を数の帯より先に出す', async style => {
  const view = render(<StyleDashboard style={style} />)
  const title = await screen.findByRole('heading', { name: 'はじめにやること' })
  const card = title.closest('section')!
  expect(card.querySelectorAll('#first-steps-list > li')).toHaveLength(style === 'restaurant' ? 10 : 7)
  const band = view.container.querySelector('[data-style-dashboard]')!
  expect(card.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
it('飲食の案内、期間の操作、数の帯はこの順に並ぶ', async () => {
  const view = render(<StyleDashboard style="restaurant" />)
  const card = (await screen.findByRole('heading', { name: 'はじめにやること' })).closest('section')!
  const controls = screen.getByLabelText('期間')
  const band = view.container.querySelector('[data-style-dashboard]')!
  expect(card.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(controls.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('専用画面の閲覧のみでもカードを隠さず、進み具合は読まずに権限がないことを出す', async () => {
  state.role = 'viewer'
  render(<StyleDashboard style="restaurant" />)
  const card = (await screen.findByRole('heading', { name: 'はじめにやること' })).closest('section')!
  expect(card.querySelectorAll('a')).toHaveLength(0)
  expect(card.textContent).toContain('この操作の権限がありません')
  expect(firstRun.enabled.filter(Boolean)).toHaveLength(0)
})

/*
  カードに置くのは9項目と再開導線だけで、
  「選んだ機能の設定」ブロックと「使い方の設定を開く」は置かない。
  使い方の状態（警告・入った物）は同じ口で読み続け、帯だけに出す。
*/
it.each(['restaurant', 'salon', 'consult', 'lesson'] as const)('%sも同じ口で使い方の状態を読むが、カードに選んだ機能の設定は置かない', async style => {
  const profile = { style, styleSelected: true, version: 2, cards: [], answers: { image: { mode: 'configured', value: 'simple' } } }
  state.get.mockResolvedValue({ success: true, data: profile })
  render(<StyleDashboard style={style} />)
  await screen.findByRole('heading', { name: 'はじめにやること' })
  await waitFor(() => { expect(state.warnings).toHaveBeenCalledWith('a'); expect(state.items).toHaveBeenCalledWith('a') })
  expect(screen.queryByRole('heading', { name: '選んだ機能の設定' })).toBeNull()
  expect(screen.queryByRole('button', { name: '使い方の設定を開く' })).toBeNull()
  expect(screen.queryByRole('button', { name: '中身を見る' })).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(state.push).not.toHaveBeenCalled()
})

it.each(['viewer', 'staff'])('%sにも使い方の設定の入口を出さず、カードから質問も保存も始めない', async role => {
  state.role = role
  render(<StyleDashboard style="restaurant" />)
  await screen.findByRole('heading', { name: 'はじめにやること' })
  await waitFor(() => { expect(state.warnings).toHaveBeenCalledWith('a'); expect(state.items).toHaveBeenCalledWith('a') })
  expect(screen.queryByRole('button', { name: '使い方の設定を開く' })).toBeNull()
  /* 「確かめる」は9項目の最終確認の行だけ。使い方の設定の入口（設定を確認する・中身を見る）は出さない。 */
  expect(screen.queryByRole('button', { name: '設定を確認する' })).toBeNull()
  expect(screen.queryByRole('button', { name: '中身を見る' })).toBeNull()
  if (role === 'viewer') expect(screen.queryAllByRole('button', { name: '開く' })).toHaveLength(0)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(state.push).not.toHaveBeenCalled()
  expect(state.save).not.toHaveBeenCalled()
})

it('設定の取得失敗を未設定にせず、同じ口を読み直せる', async () => {
  state.warnings.mockRejectedValueOnce(new Error('unavailable'))
  render(<StyleDashboard style="restaurant" />)
  const setupError = (await screen.findByText('使い方の設定を確認できませんでした')).closest('[data-list-state="error"]') as HTMLElement
  expect(setupError).not.toBeNull()
  expect(screen.queryByRole('button', { name: '使い方の設定を開く' })).toBeNull()
  // 本文（盤）にも別の読み直しがあり得るので、使い方の設定の失敗の中の読み直しを押す。
  fireEvent.click(within(setupError).getByRole('button', { name: 'もう一度読み込む' }))
  expect(await screen.findByRole('heading', { name: 'はじめにやること' })).toBeTruthy()
  await waitFor(() => expect(state.warnings).toHaveBeenCalledTimes(2))
})

it('使い方の状態が遅れたときは案内と数字を一緒に出す', async () => {
  let resolve!: (value: unknown) => void
  state.warnings.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const view = render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(state.warnings).toHaveBeenCalled())
  await waitFor(() => expect(view.container.querySelector('[data-pending="true"]')).not.toBeNull())
  await act(async () => resolve({ success: true, data: { items: [] } }))
  await waitFor(() => expect(view.container.querySelector('[data-pending="true"]')).toBeNull())
  expect(await screen.findByRole('heading', { name: 'はじめにやること' })).toBeTruthy()
  expect(await screen.findByText('未配席 1・枠閉じ 2')).toBeTruthy()
})

it.each(['restaurant', 'salon', 'consult', 'lesson'].flatMap(style => ['0', 'summary'].map(step => [style, step])))('%sは旧setup=%sでも同じ専用画面を保つ', async (style, step) => {
  state.search = `setup=${step}&range=week`
  state.get.mockResolvedValue({ success: true, data: { style, styleSelected: true, version: 2, answers: {} } })
  const view = render(<StyleDashboard style={style as 'restaurant' | 'salon' | 'consult' | 'lesson'} />)
  await waitFor(() => expect(state.replace).toHaveBeenLastCalledWith('/?range=week'))
  expect(view.container.querySelector('[data-style-dashboard]')?.getAttribute('data-style-dashboard')).toBe(style)
  expect(screen.queryByRole('dialog', { name: /使い方のスタイル|準備ができました/ })).toBeNull()
  expect(state.save).not.toHaveBeenCalled()
})

it.each(['restaurant', 'salon', 'consult', 'lesson'] as const)('%sはQRを1つだけ重ねて最初の1通の読み直しを待つ', async style => {
  state.search = 'qr=base'
  const view = render(<StyleDashboard style={style} />)
  expect(await screen.findAllByRole('dialog', { name: '友だち追加のQRコード' })).toHaveLength(1)
  await waitFor(() => expect(firstRun.watch).toHaveBeenCalledWith(true))
  expect(view.container.querySelector('[data-style-dashboard]')?.getAttribute('data-style-dashboard')).toBe(style)
})

it.each(['viewer', 'staff'])('役割%sでは専用画面のURLでも質問を開かない', async role => {
  state.search = 'setup=0&setupReturn=accounts'
  const view = render(<StyleDashboard style="restaurant" />)
  /* 質問の窓は部品を読み込んでから出る。試験が混んでいると1秒では出ないことがある。 */
  await screen.findByRole('dialog', { name: '使い方のスタイルを選ぶ' }, { timeout: 8000 })
  state.role = role
  view.rerender(<StyleDashboard style="restaurant" />)
  await screen.findByRole('heading', { name: 'はじめにやること' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each(['admin','staff','viewer'])('飲食のホームでも復旧案内を出し、%sの入口の権限を保つ',async role=>{
  state.role=role
  firstRun.notices=[{message:'予約フォームの設定が読めないため、最小の項目で受け付けています。直してください',href:'/restaurant-test/line-followup?store_id=store-a&repair_form=1'}]
  render(<StyleDashboard style="restaurant"/>)
  expect(await screen.findByText(/予約フォームの設定が読めないため/)).toBeTruthy()
  if(role==='admin')expect(screen.getByRole('link',{name:'予約フォームを直す →'}).getAttribute('href')).toBe('/restaurant-test/line-followup?store_id=store-a&repair_form=1')
  else {
    expect(screen.queryByRole('link',{name:'予約フォームを直す →'})).toBeNull()
    const button=screen.getByRole('button',{name:'予約フォームを直す →'})
    expect(button.getAttribute('aria-disabled')).toBe('true')
    const reasonId=button.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(document.getElementById(reasonId!)?.textContent).toBe(role==='viewer'?'閲覧のみのため変更できません。オーナーか管理者に頼んでください。':'この操作はオーナーか管理者だけができます。')
  }
})

it('飲食の手順が全部済むとカードを隠し、未確認があれば出す', async () => {
  firstRun.steps = buildStepsFromApi(['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'].map(key => ({ key, state: 'done', href: '/getting-started', reason: null })) as Parameters<typeof buildStepsFromApi>[0])
  firstRun.progressSteps = Object.fromEntries(['attributes', 'friendAdd', 'scenario', 'hours', 'followup', 'richMenu', 'precheck'].map(key => [key, { complete: true }]))
  const view = render(<StyleDashboard style="restaurant" />)
  await screen.findByText('未配席 1・枠閉じ 2')
  expect(screen.queryByRole('heading', { name: 'はじめにやること' })).toBeNull()
  firstRun.progressSteps = { ...firstRun.progressSteps, hours: { complete: null } }
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(await screen.findByRole('heading', { name: 'はじめにやること' })).toBeTruthy()
})

it('飲食は全手順が完了していても設定の取得中と失敗時は案内を残し、復旧後に隠す', async () => {
  firstRun.steps = buildStepsFromApi(['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'].map(key => ({ key, state: 'done', href: '/getting-started', reason: null })) as Parameters<typeof buildStepsFromApi>[0])
  firstRun.progressSteps = Object.fromEntries(['attributes', 'friendAdd', 'scenario', 'hours', 'followup', 'richMenu', 'precheck'].map(key => [key, { complete: true }]))
  let reject!: (reason: Error) => void
  state.warnings.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
  render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(state.warnings).toHaveBeenCalled())
  expect(await screen.findByRole('region', { name: 'はじめにやること', hidden: true })).toBeTruthy()
  await act(async () => reject(new Error('offline')))
  const setupError = (await screen.findByText('使い方の設定を確認できませんでした')).closest('[data-list-state="error"]') as HTMLElement
  expect(setupError).not.toBeNull()
  expect(screen.getByRole('region', { name: 'はじめにやること' })).toBeTruthy()
  // 本文（盤）にも別の読み直しがあり得るので、使い方の設定の失敗の中の読み直しを押す。
  fireEvent.click(within(setupError).getByRole('button', { name: 'もう一度読み込む' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: 'はじめにやること', hidden: true })).toBeNull())
  expect(state.warnings).toHaveBeenCalledTimes(2)
})

it.each(['bookings', 'people'])('飲食の %s タブ内に一覧を表示し、行から詳細を開ける', async (tab) => {
  state.search = `tab=${tab}`
  tabStore.ready = true
  const booking = reservation('dashboard-booking', { customer_name: '予約の見本', customer_phone: null, line_uid: null })
  vi.spyOn(restaurantTestApi, 'snapshot').mockImplementation(async () => {
    await new Promise(resolve => setTimeout(resolve, 1_200))
    return { success: true, data: snapshotOf({
      stores: [{ ...store, line_account_id: 'a' }], reservations: [booking], reservationTotal: 1,
    }) } as Awaited<ReturnType<typeof restaurantTestApi.snapshot>>
  })
  vi.spyOn(restaurantTestApi, 'openingHours').mockResolvedValue({ success: true, data: { storeId: 'store-1', hours: [], hoursStatus: 'available', version: 1, updatedBy: null, updatedAt: null } })
  vi.spyOn(restaurantTestApi, 'reservationsDay').mockResolvedValue({ success: true, data: { date: '2099-01-01', reservations: [], closures: [] } })
  vi.spyOn(restaurantTestApi, 'customerHistory').mockResolvedValue({ success: true, data: { visitCount: 0, visits: [] } })
  vi.spyOn(reservationBoardApi, 'floors').mockResolvedValue({ success: true, data: [] })
  vi.spyOn(restaurantTestApi, 'upcomingCustomers').mockResolvedValue({ success: true, data: { items: [{ key: booking.id, visitCount: 0, friend: null, reservations: [booking] }], total: 1, reservationTotal: 1, truncated: false, limit: 20, offset: 0 } })

  render(<StyleDashboard style="restaurant" />)
  if (tab === 'bookings') {
    const row = await waitFor(() => {
      const list = screen.getByRole('table', { name: '予約の一覧' })
      return within(list).getByRole('button', { name: '予約の見本' }).closest('tr')!
    }, { timeout: 10_000 })
    expect(row).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: '予約の詳細' })).toBeNull()
    fireEvent.click(row)
    const detail = await screen.findByRole('dialog', { name: '予約の詳細' })
    expect(within(detail).getByText('予約の見本 さま')).toBeTruthy()
    expect(within(detail).getByRole('heading', { name: '顧客カルテ' })).toBeTruthy()
  } else {
    const table = await screen.findByRole('table', { name: '予約済みのお客さま' }, { timeout: 10_000 })
    fireEvent.click(within(table).getByRole('button', { name: '予約の見本' }).closest('tr')!)
    expect(await screen.findByRole('dialog', { name: /^予約の見本.*名/ })).toBeTruthy()
  }
  expect(screen.queryByText(/の一覧は専用の画面にあります/)).toBeNull()
  expect(document.body.textContent).not.toContain('条件を変えるか、新しく作成してください。')
  expect(document.body.textContent).not.toContain('今の画面で見られます')
})


it.each(['restaurant', 'salon', 'consult', 'lesson'] as const)('%sの初回は手順を畳み、開く操作と保存済みの開閉を保つ', async style => {
  state.get.mockResolvedValue({ success: true, data: { style, styleSelected: true, version: 2, cards: [], answers: { image: { mode: 'configured', value: 'simple' } } } })
  const view = render(<StyleDashboard style={style} />)
  const open = await screen.findByRole('button', { name: 'はじめにやることを開く' })
  expect(open.getAttribute('aria-expanded')).toBe('false')
  expect((document.getElementById('first-steps-list') as HTMLElement).hidden).toBe(true)
  fireEvent.click(open)
  expect(screen.getByRole('button', { name: 'はじめにやることを畳む' }).getAttribute('aria-expanded')).toBe('true')
  expect(localStorage.getItem('lh:v8:first-steps-folded:a')).toBe('0')
  view.unmount()
  render(<StyleDashboard style={style} />)
  expect(await screen.findByRole('button', { name: 'はじめにやることを畳む' })).toBeTruthy()
  cleanup()
  localStorage.setItem('lh:v8:first-steps-folded:a', '1')
  render(<StyleDashboard style={style} />)
  expect(await screen.findByRole('button', { name: 'はじめにやることを開く' })).toBeTruthy()
})
