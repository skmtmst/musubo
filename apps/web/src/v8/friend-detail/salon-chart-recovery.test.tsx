// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type {
  ReadableSalonChartListItem,
  RestrictedSalonChartListItem,
  SalonChartAttachedPhoto,
  SalonChartBookingSummary,
  SalonChartDetail,
  SalonChartNote,
  SalonChartOverview,
  SalonChartPermissions,
} from '@/lib/api/salon-charts'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { findSiblingZeroGaps } from './salon-chart-geometry.test-support'
import SalonChartTab from './salon-chart-tab'
import FriendDetailV8 from './detail'

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  get: vi.fn(),
  saveNote: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  uploadPhoto: vi.fn(),
  fetchPhotoBlob: vi.fn(),
  style: { current: 'salon' as string },
  styleStatus: { current: 'ready' as 'idle' | 'loading' | 'ready' | 'error' },
  role: { current: 'owner' as string | null },
  accountId: { current: 'acc-salon' as string | null },
  searchParams: { current: new URLSearchParams('id=friend-1') },
  chatGet: vi.fn(),
  chatUpdate: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('@/lib/api/salon-charts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/salon-charts')>()
  return {
    ...actual,
    salonChartsApi: {
      overview: mocks.overview,
      get: mocks.get,
      saveNote: mocks.saveNote,
      create: mocks.create,
      update: mocks.update,
      archive: mocks.archive,
      uploadPhoto: mocks.uploadPhoto,
      fetchPhotoBlob: mocks.fetchPhotoBlob,
    },
  }
})

vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({
    data: mocks.styleStatus.current === 'ready' ? { style: mocks.style.current } : null,
    error: mocks.styleStatus.current === 'error' ? new Error('style error') : null,
    reload: vi.fn(),
    stale: false,
    status: mocks.styleStatus.current,
  }),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return {
    ...actual,
    useStaffRole: () => mocks.role.current,
  }
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: mocks.accountId.current,
    selectedAccount: mocks.accountId.current
      ? { id: mocks.accountId.current, name: '表参道サロン' }
      : null,
    accounts: [],
    loading: false,
  }),
}))

vi.mock('@/lib/operators-cache', async (o) => ({ ...(await o<typeof import('@/lib/operators-cache')>()), loadOperators: async () => ({ success: true, data: [] }) }))

vi.mock('next/link', () => ({
  default: ({ children, ...rest }: React.ComponentProps<'a'>) => <a {...rest}>{children}</a>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => mocks.searchParams.current,
  usePathname: () => '/friends/detail',
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ enabled: () => true }),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      chats: { ...actual.api.chats, get: mocks.chatGet, update: mocks.chatUpdate },
      friends: {
        ...actual.api.friends,
        store: async () => ({
          success: true,
          data: { lineAccountId: mocks.accountId.current, displayName: '表参道サロン' },
        }),
        get: async () => (await new Promise((r) => setTimeout(r, 20)), {
          success: true,
          data: {
            id: 'friend-1',
            displayName: '松本 彩香',
            lineUserId: 'U-1',
            pictureUrl: null,
            status: 'active',
            supportStatus: 'open',
            assignedOperatorId: null,
            supportMemo: '',
            tags: [],
            createdAt: '2026-01-10T00:00:00Z',
            updatedAt: '2026-12-24T00:00:00Z',
          },
        }),
        upcoming: async () => ({
          success: true,
          data: {
            nextBooking: null,
            nextBookingError: false,
            nextAutoDelivery: null,
            nextAutoDeliveryError: false,
          },
        }),
        mileage: async () => ({
          success: true,
          data: {
            summary: { programId: 'p', programName: 'p', available: 0, pending: 0, lifetimeEarned: 0, spent: 0 },
            history: [],
            insights: { accountCount: 1 },
            connections: [],
          },
        }),
        richMenu: async () => ({ success: true, data: null }),
        formSubmissions: async () => ({ success: true, data: { items: [], total: 0, nextCursor: null } }),
      },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: mocks.role.current } }) },
    },
  }
})

function defer<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makePermissions(overrides: Partial<SalonChartPermissions> = {}): SalonChartPermissions {
  return {
    readOnly: false,
    canCreate: true,
    canEditNote: true,
    canBypassAssignedRestriction: true,
    canManageRestrictedStaffAssignment: true,
    canArchive: true,
    myStaffIds: ['staff-sato'],
    ...overrides,
  }
}

function makeNote(overrides: Partial<SalonChartNote> = {}): SalonChartNote {
  return {
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    accountName: '表参道サロン',
    cautionNote: 'ジアミン系の薬剤でしみやすい。保護オイルを塗布してから始める。',
    isAttention: true,
    lockVersion: 2,
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    canEdit: true,
    updatedByStaffId: 'staff-sato',
    updatedByStaffName: '佐藤 美咲',
    createdAt: '2026-10-01T10:00:00Z',
    updatedAt: '2026-12-20T10:00:00Z',
    ...overrides,
  }
}

function makePhoto(overrides: Partial<SalonChartAttachedPhoto> = {}): SalonChartAttachedPhoto {
  return {
    id: 'photo-1',
    filename: 'finish-back.jpg',
    caption: '仕上がり（後ろ）',
    mimeType: 'image/jpeg',
    sizeBytes: 124_000,
    sortOrder: 0,
    scanStatus: 'clean',
    contentPath: '/api/salon-chart-photos/photo-1/content',
    createdAt: '2026-12-24T11:30:00Z',
    ...overrides,
  }
}

function makeDetail(overrides: Partial<SalonChartDetail> = {}): SalonChartDetail {
  return {
    id: 'chart-1',
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    accountName: '表参道サロン',
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    bookingId: 'bk-10248',
    bookingSummary: null,
    staffId: 'staff-sato',
    staffName: '佐藤 美咲',
    staffIsRetired: false,
    visitDate: '2026-12-24',
    visitTimeLabel: '11:00〜12:30',
    menuSummary: 'カット＋カラー＋保湿トリートメント',
    visibilityScope: 'all_staff',
    treatmentSummary: '根元2cmをリタッチし、毛先は透明感のあるベージュで整えました。',
    formulaNote: '根元 7-NB : 8-MT = 2:1（OX 4.5%）18分放置',
    nextProposal: '次回は1.5か月後に根元のリタッチをご案内する。',
    cautionNote: '右耳うしろがしみやすいので保護オイルを厚めに塗る。',
    photos: [makePhoto()],
    lockVersion: 3,
    canEdit: true,
    canArchive: true,
    createdByStaffId: 'staff-sato',
    updatedByStaffId: 'staff-sato',
    createdAt: '2026-12-24T12:40:00Z',
    updatedAt: '2026-12-24T12:45:00Z',
    ...overrides,
  }
}

function makeReadableItem(overrides: Partial<ReadableSalonChartListItem> = {}): ReadableSalonChartListItem {
  return {
    id: 'chart-1',
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    visitDate: '2026-12-24',
    visitTimeLabel: '11:00〜12:30',
    staffId: 'staff-sato',
    staffName: '佐藤 美咲',
    bookingId: 'bk-10248',
    menuSummary: 'カット＋カラー＋保湿トリートメント',
    treatmentPreview: '根元2cmをリタッチし、毛先は透明感のあるベージュで整えました。',
    visibilityScope: 'all_staff',
    photoCount: 1,
    hasCautionNote: true,
    restricted: false,
    canEdit: true,
    canArchive: true,
    lockVersion: 3,
    createdAt: '2026-12-24T12:40:00Z',
    updatedAt: '2026-12-24T12:45:00Z',
    ...overrides,
  }
}

function makeRestrictedItem(overrides: Partial<RestrictedSalonChartListItem> = {}): RestrictedSalonChartListItem {
  return {
    id: 'chart-secret',
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    isFromPreviousStore: false,
    previousStoreName: null,
    previousStoreLabel: null,
    visitDate: '2026-11-16',
    visitTimeLabel: null,
    staffId: 'staff-tanaka',
    staffName: '田中 健太',
    bookingId: null,
    menuSummary: null,
    treatmentPreview: null,
    visibilityScope: 'assigned_and_managers',
    photoCount: null,
    hasCautionNote: null,
    restricted: true,
    canEdit: false,
    canArchive: false,
    lockVersion: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  }
}

function makeOverview(overrides: Partial<SalonChartOverview> = {}): SalonChartOverview {
  const selectedChart = overrides.selectedChart !== undefined ? overrides.selectedChart : makeDetail()
  const items = overrides.items ?? (selectedChart ? [makeReadableItem({ id: selectedChart.id })] : [])
  return {
    friendId: 'friend-1',
    lineAccountId: 'acc-salon',
    accountName: '表参道サロン',
    hasAnyContent: true,
    note: makeNote(),
    previousNotes: [],
    items,
    selectedChart,
    requestedBooking: null,
    restricted: false,
    selection: {
      status: selectedChart ? 'selected' : 'empty',
      chartId: selectedChart?.id ?? null,
      bookingId: null,
      message: null,
    },
    staffOptions: [
      { id: 'staff-sato', displayName: '佐藤 美咲', isSelf: true },
      { id: 'staff-tanaka', displayName: '田中 健太', isSelf: false },
    ],
    permissions: makePermissions(),
    paging: {
      limit: 20,
      hasMore: false,
      nextCursor: null,
    },
    ...overrides,
  }
}

let createdObjectUrls: string[] = []
let revokedObjectUrls: string[] = []
let blobCounter = 0

beforeEach(() => {
  vi.resetAllMocks()
  clearToastsForTest()
  createdObjectUrls = []
  revokedObjectUrls = []
  blobCounter = 0
  mocks.style.current = 'salon'
  mocks.styleStatus.current = 'ready'
  mocks.role.current = 'owner'
  mocks.accountId.current = 'acc-salon'
  mocks.searchParams.current = new URLSearchParams('id=friend-1')

  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    blobCounter += 1
    const url = `blob:salon-test-${blobCounter}`
    createdObjectUrls.push(url)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    revokedObjectUrls.push(url)
  })

  mocks.fetchPhotoBlob.mockResolvedValue(new Blob(['img-bytes'], { type: 'image/jpeg' }))
  mocks.overview.mockResolvedValue({ success: true, data: makeOverview() })
})

afterEach(() => {
  cleanup()
  clearToastsForTest()
  vi.restoreAllMocks()
})

const NEW_PLACEHOLDER = '施術した内容や仕上がりのポイントを入力してください'
const latest = makeDetail({ id: 'chart-latest', visitDate: '2026-12-24', menuSummary: '最新の来店メニュー', treatmentSummary: '最新の来店の施術', photos: [] })
const older = makeDetail({ id: 'chart-older', visitDate: '2026-11-10', menuSummary: '11月の来店メニュー', treatmentSummary: '11月の施術', photos: [] })
const booking: SalonChartBookingSummary = {
  id: 'bk-old', lineAccountId: 'acc-salon', startsAt: '2026-10-01T01:00:00Z', endsAt: '2026-10-01T02:00:00Z',
  visitDate: '2026-10-01', visitTimeLabel: '10:00〜11:00', staffId: 'staff-sato', staffName: '佐藤 美咲',
  menuName: '予約のメニュー', status: 'completed', isFromPreviousStore: false, canCreateChart: true,
}
const listItems = [
  makeReadableItem({ id: 'chart-latest', visitDate: '2026-12-24', menuSummary: '最新の来店メニュー' }),
  makeReadableItem({ id: 'chart-older', visitDate: '2026-11-10', menuSummary: '11月の来店メニュー' }),
]
/** サーバーの選び方（chartId → bookingId → 指定なしは最新）をまねる。 */
function serverLikeOverview(byId: Record<string, SalonChartDetail> = { 'chart-latest': latest, 'chart-older': older }) {
  mocks.overview.mockImplementation(async (_f: string, p: { chartId?: string | null; bookingId?: string | null }) => {
    if (p?.chartId) return { success: true, data: makeOverview({ items: listItems, selectedChart: byId[p.chartId] ?? latest }) }
    if (p?.bookingId) return { success: true, data: makeOverview({ items: listItems, selectedChart: null, requestedBooking: booking, selection: { status: 'booking_draft', chartId: null, bookingId: 'bk-old', message: null } }) }
    return { success: true, data: makeOverview({ items: listItems, selectedChart: latest }) }
  })
  mocks.get.mockImplementation(async (_f: string, id: string) => ({ success: true, data: { chart: byId[id] } }))
}
function Host({ bookingId = null as string | null }) {
  const [target, setTarget] = React.useState<string | null>(bookingId)
  return <><ToastHost /><SalonChartTab friendId="friend-1" accountId="acc-salon" initialChartId={null} initialBookingId={target} onClearUrlTarget={() => setTimeout(() => setTarget(null), 0)} /></>
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)) })
async function saveNoteViaDialog() {
  mocks.saveNote.mockResolvedValue({ success: true, data: { note: makeNote({ lockVersion: 3 }) } })
  fireEvent.click(screen.getByRole('button', { name: '編集する' }))
  const dialog = await screen.findByRole('dialog', { name: '毎回の注意を編集' })
  fireEvent.change(within(dialog).getByDisplayValue(/ジアミン系/), { target: { value: '注意を直した' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(mocks.saveNote).toHaveBeenCalledTimes(1))
  await settle()
}


const saveBtn = () => screen.getByRole('button', { name: 'カルテを保存する' })
const save = async () => { fireEvent.click(saveBtn()); await settle() }
async function startNew() {
  await screen.findByDisplayValue('最新の来店の施術')
  fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
  return screen.findByPlaceholderText(NEW_PLACEHOLDER)
}
const chat = { id: 'friend-1', status: 'unread', operatorId: null, operatorName: null, notes: '', revision: 1 }
async function openDetail() {
  serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
  mocks.chatGet.mockResolvedValue({ success: true, data: chat }); mocks.chatUpdate.mockResolvedValue({ success: true, data: { ...chat, revision: 2 } })
  render(<FriendDetailV8 />)
  fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書きかけの施術' } })
  fireEvent.click(screen.getByRole('button', { name: '個別操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '対応状況を編集' })); await settle()
  return screen.findByRole('dialog', { name: '対応・メモを編集' })
}
describe('カルテの下書きと保存結果', () => {
  it('書きかけで［対応状況を編集］を保存しても残る', async () => {
    const dialog = await openDetail()
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
    for (let i = 0; i < 12; i += 1) { await act(async () => { await new Promise((r) => setTimeout(r, 8)) });  }
    expect(mocks.chatUpdate).toHaveBeenCalledTimes(1)
    expect(screen.queryByDisplayValue('書きかけの施術')).not.toBeNull()
  })
  it('［対応状況を編集］を保存せず閉じれば残る', async () => {
    const dialog = await openDetail()
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' })); await settle()
    expect(screen.queryByDisplayValue('書きかけの施術')).not.toBeNull()
  })
  it('注意の保存後の読み直しが失敗し、もう一度読み込んでも書きかけが残る', async () => {
    serverLikeOverview(); render(<Host />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書きかけの施術' } })
    mocks.overview.mockRejectedValueOnce(new ApiError(503, 'x'))
    await saveNoteViaDialog()
    const shown = screen.queryByDisplayValue('書きかけの施術') !== null
    const retry = screen.queryByRole('button', { name: /もう一度|再読み込み|再試行/ })
    expect(shown).toBe(true)
    if (retry) { fireEvent.click(retry); await settle() }
    expect(screen.queryByDisplayValue('書きかけの施術')).not.toBeNull()
  })
  it('照合した時にほかの人の更新が入っていれば、黙って上書きしない', async () => {
    serverLikeOverview()
    const other = makeDetail({ id: 'saved', lockVersion: 2, treatmentSummary: '最初の本文＋別の人の追記', bookingId: null, photos: [] })
    mocks.create.mockRejectedValueOnce(new ApiError(503, 'x')).mockRejectedValueOnce(new ApiError(409, 'x', 'idempotency_conflict')).mockResolvedValueOnce({ success: true, data: { chart: other, replayed: true } })
    mocks.update.mockResolvedValue({ success: true, data: { chart: other } })
    render(<Host />); const box = await startNew()
    fireEvent.change(box, { target: { value: '最初の本文' } }); await save()
    fireEvent.change(box, { target: { value: '最初の本文と自分の追記' } }); await save()
    await save()
    expect(mocks.update).not.toHaveBeenCalled()
  })
  it.each(['例外', '失敗応答'])('入力の誤りが%sで断られた後の本文で保存を照合する', async (outcome) => {
    serverLikeOverview()
    let receipt: string | null = null; const saved = makeDetail({ id: 'saved', treatmentSummary: '2回目', bookingId: null, photos: [], lockVersion: 1 })
    let n = 0
    mocks.create.mockImplementation(async (_f: string, input: { treatmentSummary: string }) => {
      n += 1
      if (n === 1) {
        if (outcome === '失敗応答') return { success: false, error: '担当スタッフを選んでください' }
        throw new ApiError(422, 'この店舗の有効な担当スタッフを選んでください', 'invalid_staff', undefined)
      }
      const body = JSON.stringify(input)
      if (receipt === null) { receipt = body; throw new ApiError(503, 'x') }
      if (receipt !== body) throw new ApiError(409, 'x', 'idempotency_conflict')
      return { success: true, data: { chart: { ...saved, ...(input as Partial<SalonChartDetail>) }, replayed: true } }
    })
    render(<Host />); const box = await startNew()
    fireEvent.change(box, { target: { value: '1回目' } }); await save()
    fireEvent.change(box, { target: { value: '2回目' } }); await save()
    fireEvent.change(box, { target: { value: '2回目と追記' } }); await save()
    const text = document.body.textContent ?? ''
    expect(text).toContain('保存済みのカルテを確認しました')
  })
  it('開発用の二重実行でもカルテが開く', async () => {
    serverLikeOverview(); render(<React.StrictMode><Host /></React.StrictMode>); await settle()
    expect(screen.queryByDisplayValue('最新の来店の施術')).not.toBeNull()
  })
  it('照合で更新に移った後、［この予約のカルテを開く］が効かないまま残らない', async () => {
    serverLikeOverview()
    const saved = makeDetail({ id: 'saved', treatmentSummary: '最初', bookingId: 'bk-old', photos: [], lockVersion: 1 })
    mocks.create.mockRejectedValueOnce(new ApiError(503, 'x')).mockRejectedValueOnce(new ApiError(409, 'x', 'idempotency_conflict')).mockImplementationOnce(async (_friend, input) => ({ success: true, data: { chart: { ...saved, ...input }, replayed: true } }))
    render(<Host bookingId="bk-old" />); const box = await screen.findByPlaceholderText(NEW_PLACEHOLDER)
    fireEvent.change(box, { target: { value: '最初' } }); await save()
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: saved, items: listItems }) })
    fireEvent.change(box, { target: { value: '最初と追記' } }); await save()
    expect(screen.queryByRole('button', { name: 'この予約のカルテを開く' })).toBeNull()
  })
  it('その予約のカルテが見られない範囲の時、無いボタンを案内しない', async () => {
    serverLikeOverview(); render(<Host bookingId="bk-old" />)
    const box = await screen.findByPlaceholderText(NEW_PLACEHOLDER)
    mocks.create.mockRejectedValue(new ApiError(409, 'x', 'booking_chart_already_exists'))
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: null, items: [makeRestrictedItem()], selection: { status: 'restricted', chartId: 'chart-secret', bookingId: 'bk-old', message: null } }) })
    fireEvent.change(box, { target: { value: '書いた文' } }); await save()
    const told = document.body.textContent?.includes('この予約のカルテを開いてください'); const button = screen.queryByRole('button', { name: 'この予約のカルテを開く' })
    expect(!told || button !== null).toBe(true)
  })
  it('別の日を読み込んでいる間は、前の日の保存ができない', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    mocks.get.mockReturnValue(defer<never>().promise)
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    const b = screen.queryByRole('button', { name: 'カルテを保存する' }) as HTMLButtonElement | null
    expect(b === null || b.disabled || b.getAttribute('aria-disabled') === 'true').toBe(true)
  })
  it('保存後の読み直しが失敗し、もう一度読み込んだら保存した日が開く', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    fireEvent.change(await screen.findByDisplayValue('11月の施術'), { target: { value: '11月に追記' } })
    mocks.update.mockResolvedValue({ success: true, data: { chart: older } }); mocks.overview.mockRejectedValueOnce(new ApiError(503, 'x'))
    await save()
    const retry = screen.queryByRole('button', { name: /もう一度|再読み込み|再試行/ }); if (retry) { fireEvent.click(retry); await settle() }
    expect(screen.queryByDisplayValue('11月に追記')).not.toBeNull()
    expect(mocks.overview).toHaveBeenLastCalledWith('friend-1', expect.objectContaining({ chartId: older.id }))
  })
  it('既存のカルテが結果不明の後に書き足しても、自分の保存をほかの人の保存と言わない', async () => {
    serverLikeOverview()
    const mine = { ...latest, treatmentSummary: '1回目の直し', lockVersion: 4 }
    mocks.update.mockRejectedValueOnce(new ApiError(503, 'x')).mockRejectedValue(new ApiError(409, 'x', 'version_conflict', { currentChart: mine, updatedAt: mine.updatedAt }))
    render(<Host />); const box = await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.change(box, { target: { value: '1回目の直し' } }); await save()
    fireEvent.change(box, { target: { value: '1回目の直しと追記' } }); await save()
    expect(screen.getByDisplayValue('1回目の直しと追記')).toBeTruthy()
    expect(screen.queryByText(/ほかの人が/)).toBeNull()
  })
  it('競合の読み直しを確定した後も、次の書きかけは守られる', async () => {
    serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    mocks.update.mockRejectedValue(new ApiError(409, 'x', 'version_conflict'))
    render(<FriendDetailV8 />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '捨てる文' } }); await save()
    fireEvent.click(screen.getByRole('button', { name: '最新を読み込んで続ける' }))
    const d = await screen.findByRole('dialog'); fireEvent.click(within(d).getByRole('button', { name: /保存せず|移る|破棄/ })); await settle()
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '次の書きかけ' } })
    fireEvent.click(screen.getByText('履歴', { selector: 'a' })); expect(await screen.findByRole('dialog')).toBeTruthy()
  })
  it('連打しても作成は1回だけ送る', async () => {
    serverLikeOverview(); mocks.create.mockReturnValue(defer<never>().promise)
    render(<Host />); const box = await startNew(); fireEvent.change(box, { target: { value: '文' } })
    const b = saveBtn(); act(() => { b.click(); b.click(); b.click() }); await settle()
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })
  it('照合の途中で友だちが替われば、続きが次の友だちへ入らない', async () => {
    serverLikeOverview(); const late = defer<unknown>()
    mocks.create.mockRejectedValueOnce(new ApiError(503, 'x')).mockRejectedValueOnce(new ApiError(409, 'x', 'idempotency_conflict')).mockReturnValueOnce(late.promise)
    const props = { accountId: 'acc-salon', initialChartId: null, initialBookingId: null }
    const v = render(<SalonChartTab friendId="friend-1" {...props} />); const box = await startNew()
    fireEvent.change(box, { target: { value: 'Aさんの文' } }); await save()
    fireEvent.change(box, { target: { value: 'Aさんの文と追記' } }); await save()
    v.rerender(<SalonChartTab friendId="friend-2" {...props} />); await settle()
    await act(async () => { late.resolve({ success: true, data: { chart: makeDetail({ id: 'a-saved', lockVersion: 1, treatmentSummary: 'Aさんの文', photos: [] }), replayed: true } }) }); await settle()
    expect(screen.queryByText(/保存済みのカルテを確認しました/)).toBeNull(); expect(screen.queryByDisplayValue(/Aさんの文/)).toBeNull(); expect(mocks.update).not.toHaveBeenCalled()
  })
  it('予約の作成済みで［この予約のカルテを開く］を押すと、捨てる前に確認が出る', async () => {
    const saved = makeDetail({ id: 'saved', treatmentSummary: '先の人の本文', bookingId: 'bk-old', photos: [] })
    serverLikeOverview({ 'chart-latest': latest, 'chart-older': older, saved })
    render(<Host bookingId="bk-old" />); const box = await screen.findByPlaceholderText(NEW_PLACEHOLDER)
    mocks.create.mockRejectedValue(new ApiError(409, 'x', 'booking_chart_already_exists')); mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: saved, items: listItems }) })
    fireEvent.change(box, { target: { value: '書いた文' } }); await save()
    fireEvent.click(await screen.findByRole('button', { name: 'この予約のカルテを開く' })); await settle()
    expect(screen.queryByDisplayValue('書いた文')).not.toBeNull()
    const d = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    fireEvent.click(within(d).getByRole('button', { name: '編集を続ける', exact: true })); await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByDisplayValue('書いた文')).toBeTruthy()
    expect(screen.queryByDisplayValue('先の人の本文')).toBeNull()
    expect(mocks.get).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'この予約のカルテを開く' }))
    const discard = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    expect(screen.getByDisplayValue('書いた文')).toBeTruthy()
    fireEvent.click(within(discard).getByRole('button', { name: '保存せずに切り替える', exact: true })); await settle()
    expect(await screen.findByDisplayValue('先の人の本文')).toBeTruthy()
    expect(screen.queryByDisplayValue('書いた文')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mocks.get).toHaveBeenCalledWith('friend-1', 'saved', expect.objectContaining({ accountId: 'acc-salon' }))
  })
  it.each(['tab', 'friend'] as const)('%sへの移動は共通窓で残す・離れるを選べ、保存中は移動できない', async (target) => {
    window.history.replaceState(null, '', '/friends/detail?id=friend-1&tab=charts')
    serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    render(<><FriendDetailV8 /><a href="/friends/detail?id=friend-2&tab=charts">別の友だちへ</a></>)
    const box = await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.change(box, { target: { value: '残したい施術' } })
    const link = target === 'tab' ? screen.getByText('履歴', { selector: 'a' }) : screen.getByText('別の友だちへ')
    const href = link.getAttribute('href')
    fireEvent.click(link)
    const dialog = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    const leave = within(dialog).getByRole('button', { name: '保存せずに移る', exact: true })
    const stay = within(dialog).getByRole('button', { name: '編集を続ける', exact: true })
    expect(leave.getAttribute('data-dialog-action')).toBe('secondary')
    expect(stay.getAttribute('data-dialog-action')).toBe('primary')
    expect(leave.compareDocumentPosition(stay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(stay); await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByDisplayValue('残したい施術')).toBeTruthy()
    expect(mocks.push).not.toHaveBeenCalled()

    const pending = defer<unknown>()
    mocks.update.mockReturnValueOnce(pending.promise)
    fireEvent.click(saveBtn())
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    fireEvent.click(link); await settle()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByDisplayValue('残したい施術')).toBeTruthy()
    await act(async () => { pending.reject(new ApiError(503, 'offline')) }); await settle()

    fireEvent.click(link)
    const again = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    fireEvent.click(within(again).getByRole('button', { name: '保存せずに移る', exact: true })); await settle()
    expect(mocks.push).toHaveBeenCalledWith(href)
    expect(screen.queryByDisplayValue('残したい施術')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('カルテ保存中は別の予約のカルテへ切り替えない', async () => {
    serverLikeOverview()
    const pending = defer<unknown>()
    mocks.update.mockReturnValue(pending.promise)
    render(<Host />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '保存中の施術' } })
    fireEvent.click(saveBtn())
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    expect(mocks.get).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByDisplayValue('保存中の施術')).toBeTruthy()
    await act(async () => { pending.reject(new ApiError(503, 'offline')) }); await settle()
  })

  it('テンプレートを送る前に書きかけの確認を出す', async () => {
    mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    serverLikeOverview(); render(<FriendDetailV8 />)
    fireEvent.change(await screen.findByDisplayValue('最新の来店の施術'), { target: { value: '書きかけ' } })
    fireEvent.click(screen.getByRole('button', { name: '個別操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'テンプレートを送る' }))
    await settle()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('書きかけ')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('入力を戻した後は新しい下書きの本文で照合する', async () => {
    serverLikeOverview()
    const receipts = new Map<string, string>()
    const saved = makeDetail({ id: 'saved', treatmentSummary: '次の本文', bookingId: null, photos: [], lockVersion: 1 })
    mocks.create.mockImplementation(async (_friend: string, input: unknown, key: string) => {
      const body = JSON.stringify(input)
      if (!receipts.has(key)) { receipts.set(key, body); throw new ApiError(503, 'timeout') }
      if (receipts.get(key) !== body) throw new ApiError(409, 'conflict', 'idempotency_conflict')
      return { success: true, data: { chart: { ...saved, ...(input as Partial<SalonChartDetail>) }, replayed: true } }
    })
    render(<Host />)
    const box = await startNew()
    fireEvent.change(box, { target: { value: '最初の本文' } }); await save()
    fireEvent.click(screen.getByRole('button', { name: '入力を戻す' }))
    fireEvent.change(box, { target: { value: '次の本文' } }); await save()
    fireEvent.change(box, { target: { value: '次の本文と追記' } }); await save()
    expect(screen.getByText(/保存済みのカルテを確認しました/)).toBeTruthy()
    expect(screen.getByDisplayValue('次の本文と追記')).toBeTruthy()
  })

  it('保存後もURLから指定した別の予約のカルテを開く', async () => {
    serverLikeOverview()
    mocks.update.mockResolvedValue({ success: true, data: { chart: latest } })
    const view = render(<SalonChartTab friendId="friend-1" accountId="acc-salon" initialChartId={null} initialBookingId={null} />)
    await screen.findByDisplayValue('最新の来店の施術')
    await save()
    view.rerender(<SalonChartTab friendId="friend-1" accountId="acc-salon" initialChartId={null} initialBookingId="bk-old" />)
    await settle()
    expect(mocks.overview.mock.calls.at(-1)?.[1]).toMatchObject({ chartId: null, bookingId: 'bk-old' })
    expect(screen.queryByDisplayValue('最新の来店の施術')).toBeNull()
  })

  it('予約URLの初回取得に失敗しても再試行は同じ予約を開く', async () => {
    serverLikeOverview()
    mocks.overview.mockRejectedValueOnce(new ApiError(503, 'offline'))
    render(<SalonChartTab friendId="friend-1" accountId="acc-salon" initialChartId={null} initialBookingId="bk-old" />)
    const retry = await screen.findByRole('button', { name: /もう一度|再読み込み|再試行/ })
    fireEvent.click(retry); await settle()
    expect(mocks.overview.mock.calls.at(-1)?.[1]).toMatchObject({ chartId: null, bookingId: 'bk-old' })
    expect(screen.queryByDisplayValue('最新の来店の施術')).toBeNull()
    expect(screen.getByRole('button', { name: 'カルテを保存する' })).toBeTruthy()
  })

  it('結果不明の保存がない版競合は同じ本文でも比較を案内する', async () => {
    serverLikeOverview()
    const current = { ...latest, lockVersion: latest.lockVersion + 1 }
    mocks.update.mockRejectedValue(new ApiError(409, 'conflict', 'version_conflict', { currentChart: current, updatedAt: current.updatedAt }))
    render(<Host />)
    await screen.findByDisplayValue('最新の来店の施術'); await save()
    expect(screen.getByText(/ほかの人が/)).toBeTruthy()
    expect(screen.queryByText(/保存済みの内容を確認しました/)).toBeNull()
    expect(screen.getByRole('button', { name: '違いを比べる' })).toBeTruthy()
  })

})
