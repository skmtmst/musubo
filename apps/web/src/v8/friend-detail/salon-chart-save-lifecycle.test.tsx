// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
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
import { useSalonChartController } from './use-salon-chart-controller'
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
  chatGet: vi.fn(), friendGet: vi.fn(), fieldsGet: vi.fn(), fieldsSave: vi.fn(), addTag: vi.fn(), tagsList: vi.fn(),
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
        get: mocks.friendGet, addTag: mocks.addTag, removeTag: mocks.addTag,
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
      tags: { ...actual.api.tags, list: mocks.tagsList },
      friendFields: { ...actual.api.friendFields, forFriend: mocks.fieldsGet, saveForFriend: mocks.fieldsSave },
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

const person = (id: string) => ({ id, displayName: id === 'friend-1' ? '松本 彩香' : '別人 花子', lineUserId: 'U', pictureUrl: null, status: 'active', supportStatus: 'open', assignedOperatorId: null, supportMemo: '', tags: [{ id: 't1', name: 'VIP', color: '#888' }], createdAt: '2026-01-10T00:00:00Z', updatedAt: '2026-12-24T00:00:00Z' })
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
  mocks.friendGet.mockImplementation(async (id: string) => ({ success: true, data: person(id) }))
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
  mocks.fieldsGet.mockImplementation(async () => ({ success: true, data: { hiddenPersonalCount: 0, items: [{ id: 'name', name: '名前', type: 'text', fixedKey: 'name', value: '松本', status: 'active' }, { id: 'pet', name: 'ペット', type: 'text', folderId: null, value: 'もも', status: 'active' }] } }))
  mocks.fieldsSave.mockResolvedValue({ success: true, data: { updated: 1 } })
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

const fill = (from: string, to: string) => fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } })
const hang = (p?: { signal?: AbortSignal }) => new Promise((_, rej) => p?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))
const texts = () => document.body.textContent ?? ''

const say = (..._args: unknown[]) => {}
const openCharts = async () => { serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts'); const v = render(<><ToastHost /><FriendDetailV8 /></>); await screen.findByDisplayValue('最新の来店の施術'); return v }
const dialogsShown = () => screen.queryAllByRole('dialog').length + screen.queryAllByRole('alertdialog').length
const clickTab = async (key: string) => { const passed = fireEvent.click(document.querySelector(`a[href*="tab=${key}"]`)!); await settle(); return { passed, dialogs: dialogsShown() } }
const fieldsOk = (pet = 'もも', name = '松本') => ({ success: true, data: { hiddenPersonalCount: 0, items: [{ id: 'name', name: '名前', type: 'text', fixedKey: 'name', value: name, status: 'active' }, { id: 'pet', name: 'ペット', type: 'text', folderId: null, value: pet, status: 'active' }] } })
async function openInfoDraft() {
  mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=info'); const v = render(<><ToastHost /><FriendDetailV8 /></>)
  fireEvent.change(await screen.findByDisplayValue('もも'), { target: { value: 'こむぎ（書きかけ）' } }); return v
}
async function saveBasic() {
  const basic = document.querySelector('section[aria-label="基本"]') as HTMLElement; fireEvent.click(within(basic).getByRole('button', { name: /編集/ })); await settle()
  fireEvent.change(within(basic).getAllByRole('textbox')[0]!, { target: { value: '松本 彩' } }); fireEvent.click(within(basic).getByRole('button', { name: '保存する' })); await settle()
}
const saveSupport = async () => {
  mocks.chatGet.mockResolvedValue({ success: true, data: chat }); mocks.chatUpdate.mockResolvedValue({ success: true, data: { ...chat, revision: 2 } })
  fireEvent.click(screen.getByRole('button', { name: '個別操作' })); fireEvent.click(await screen.findByRole('menuitem', { name: '対応状況を編集' })); await settle()
  fireEvent.click(within(screen.getByRole('dialog', { name: '対応・メモを編集' })).getByRole('button', { name: '保存する' })); await settle()
}
const savedLatest = { ...latest, treatmentSummary: '保存する文', lockVersion: 4 }
const abortable = (p: { signal?: AbortSignal }, ms: number, value: () => unknown) => new Promise((res, rej) => { p?.signal?.addEventListener('abort', () => rej(new DOMException('a', 'AbortError'))); setTimeout(() => res(value()), ms) })
const wait = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const doArchive = async () => { fireEvent.click(screen.getByRole('button', { name: /このカルテを保管する/ })); fireEvent.click(await screen.findByRole('button', { name: '保管する' })); await settle() }
const newNote = () => makeNote({ cautionNote: '注意を直した', lockVersion: 3 })
const refreshed = (over = {}) => ({ success: true, data: makeOverview({ items: listItems, selectedChart: latest, note: newNote(), ...over }) })
const afterArchive = () => ({ success: true, data: makeOverview({ items: [listItems[1]!], selectedChart: older }) })
const BANNER = '一覧と毎回の注意を最新にできていません'
const openLatest = async () => { serverLikeOverview(); const v = render(<Host />); await screen.findByDisplayValue('最新の来店の施術'); return v }
const canWrite = () => { const b = screen.queryByDisplayValue('最新の来店の施術') as HTMLTextAreaElement | null; return Boolean(b && !b.disabled && !b.readOnly) }

beforeEach(() => { window.history.replaceState({}, '', '/friends/detail?id=friend-1') })
describe('保存と一覧再取得の整合性', () => {
  it('保管後の読み直しが失敗した時、保管したカルテが書ける形で残らない', async () => {
    await openLatest(); mocks.archive.mockResolvedValue({ success: true, data: {} }); mocks.overview.mockRejectedValue(new ApiError(503, 'x')); await doArchive()
    say('Q1 書ける', canWrite(), '知らせ', texts().includes(BANNER), '保存ボタン', Boolean(screen.queryByRole('button', { name: 'カルテを保存する' }))); expect(canWrite()).toBe(false)
    expect(screen.queryByRole('button', { name: /最新の来店メニュー/ })).toBeNull()
  })
  it('保管後の失敗から［もう一度読み込む］が成功したら、保管したカルテが閉じる', async () => {
    await openLatest(); mocks.archive.mockResolvedValue({ success: true, data: {} }); mocks.overview.mockRejectedValue(new ApiError(503, 'x')); await doArchive(); mocks.overview.mockResolvedValue(afterArchive())
    fireEvent.click(screen.getAllByRole('button', { name: /もう一度/ })[0]!); await settle(); say('Q1b 書ける', canWrite(), '知らせ', texts().includes(BANNER), '履歴に', texts().includes('最新の来店メニュー')); expect(canWrite()).toBe(false)
  })
  it('保管後の読み直し中に注意を保存しても、保管したカルテが閉じる', async () => {
    await openLatest(); mocks.archive.mockResolvedValue({ success: true, data: {} }); mocks.overview.mockImplementation((_f: string, p: never) => abortable(p, 5000, afterArchive)); await doArchive(); mocks.overview.mockResolvedValue({ success: true, data: { ...afterArchive().data, note: newNote() } }); await saveNoteViaDialog(); say('Q1d 書ける', canWrite(), '知らせ', texts().includes(BANNER)); expect(canWrite()).toBe(false)
  })
  it.each([{ lockVersion: 1, reconcile: false }, { lockVersion: 2, reconcile: false }, { lockVersion: 1, reconcile: true }, { lockVersion: 2, reconcile: true }])('版$lockVersion・照合$reconcileでも内容が異なる新規の結果不明→ほかの人が更新→同じ内容で再送した時、ほかの人の内容を古い文で隠さない', async ({ lockVersion, reconcile }) => {
    await openLatest(); fireEvent.click(screen.getByRole('button', { name: '来店を追加' })); fireEvent.change(await screen.findByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '自分の文' } })
    mocks.create.mockRejectedValueOnce(new ApiError(503, 'x')); await save()
    const now = makeDetail({ id: 'saved', lockVersion, treatmentSummary: 'ほかの人が直した文', cautionNote: 'かぶれあり・使用中止', bookingId: null, photos: [] })
    if (reconcile) mocks.create.mockRejectedValueOnce(new ApiError(409, 'conflict', 'idempotency_conflict'))
    mocks.create.mockResolvedValue({ success: true, data: { chart: now, replayed: true } }); mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ items: [makeReadableItem({ id: 'saved' }), ...listItems], selectedChart: now }) }); await save()
    say('Q2 自分の文', Boolean(screen.queryByDisplayValue('自分の文')), 'ほかの人の文', Boolean(screen.queryByDisplayValue('ほかの人が直した文')), '保存した知らせ', texts().includes('カルテを保存しました'), '競合の案内', /ほかの人|別の人/.test(texts()))
    expect(screen.getByDisplayValue('自分の文')).toBeTruthy()
    expect(texts()).toMatch(/ほかの人|別の人/)
    expect(texts()).not.toContain('カルテを保存しました')
    fireEvent.click(screen.getByRole('button', { name: '違いを比べる' }))
    await settle()
    expect(texts()).toContain('ほかの人が直した文')
    expect(texts()).toContain('かぶれあり・使用中止')
    expect(screen.getByDisplayValue('自分の文')).toBeTruthy()
  })
  it('読み直しが失敗し続ける間、再試行の待ち時間にも古い注意だけを見せない', async () => {
    await openLatest(); mocks.overview.mockRejectedValue(new ApiError(503, 'x')); await saveNoteViaDialog(); expect(texts()).toContain(BANNER); const d = defer<unknown>(); mocks.overview.mockReturnValue(d.promise); fireEvent.click(screen.getAllByRole('button', { name: /もう一度/ })[0]!); await settle()
    expect(screen.getByRole('button', { name: '読み込み中…' }).hasAttribute('disabled')).toBe(true)
    const during = texts().includes(BANNER); const old = texts().includes('ジアミン系'); d.reject(new ApiError(503, 'x')); await settle(); say('Q5 待つ間の知らせ', during, '古い注意', old, '再失敗後の知らせ', texts().includes(BANNER)); expect(texts()).toContain(BANNER); expect(during).toBe(true)
  })
  it('［さらに読み込む］の途中でカルテを保存しても、その後さらに読み込める', async () => {
    const paged = (o = {}) => ({ success: true, data: makeOverview({ items: listItems, selectedChart: latest, paging: { limit: 20, hasMore: true, nextCursor: 'c1' }, ...o }) })
    mocks.overview.mockImplementation((_f: string, p: { cursor?: string; signal?: AbortSignal }) => p.cursor ? abortable(p, 5000, paged) : Promise.resolve(paged())); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    fireEvent.click(screen.getByRole('button', { name: /さらに|もっと/ })); await settle(); fill('最新の来店の施術', '保存する文'); mocks.update.mockResolvedValue({ success: true, data: { chart: savedLatest } }); await save(); const before = mocks.overview.mock.calls.length
    const b = [...document.querySelectorAll('button')].find(x => /さらに|もっと|読み込み中|読み込んで/.test(x.textContent ?? '')); say('Q6', b?.textContent, b?.disabled, b?.getAttribute('aria-busy')); if (b) fireEvent.click(b); await settle(); expect(mocks.overview.mock.calls.length).toBe(before + 1)
  })
})

describe('結果不明の作成を同じ鍵で保存し直す', () => {
  it.each(['別の日', '新規来店', '別タブ', '別の友だち', '別の店', 'もう一度保存'])('%sへの操作と遅い応答を整合させる', async (action) => {
    serverLikeOverview()
    const props = { friendId: 'friend-1', accountId: 'acc-salon', initialChartId: null, initialBookingId: null }
    const view = renderHook(p => useSalonChartController(p), { initialProps: props })
    await waitFor(() => expect(view.result.current.loadStatus).toBe('ready'))
    act(() => view.result.current.requestNavigation({ kind: 'new_walkin' }))
    await settle()
    act(() => view.result.current.setDraft(d => ({ ...d, treatmentSummary: '保存する文' })))
    mocks.create.mockRejectedValueOnce(new ApiError(503, 'timeout'))
    await act(async () => { await view.result.current.handleSaveRecord() })
    const pending = defer<never>()
    mocks.create.mockReturnValueOnce(pending.promise)
    let saving!: Promise<void>
    act(() => { saving = view.result.current.handleSaveRecord() })
    const payload = mocks.create.mock.calls[1]![1]
    expect(mocks.create.mock.calls[1]![2]).toBe(mocks.create.mock.calls[0]![2])
    if (action === '別の日') act(() => view.result.current.requestNavigation({ kind: 'select_chart', chartId: older.id }))
    if (action === '新規来店') act(() => view.result.current.requestNavigation({ kind: 'new_walkin' }))
    if (action === 'もう一度保存') await act(async () => { await view.result.current.handleSaveRecord() })
    if (action === '別の友だち') view.rerender({ ...props, friendId: 'friend-2' })
    if (action === '別の店') view.rerender({ ...props, accountId: 'acc-other' })
    if (action === '別タブ') view.unmount()
    await act(async () => {
      pending.resolve({ success: true, data: { chart: makeDetail({ ...payload, id: 'saved-retry', lockVersion: 1 }), replayed: true } } as never)
      await saving
    })
    expect(mocks.create).toHaveBeenCalledTimes(2)
    if (['別の日', '新規来店', 'もう一度保存'].includes(action)) {
      expect(view.result.current.draft.treatmentSummary).toBe('保存する文')
      expect(view.result.current.editorMode).toMatchObject({ kind: 'edit', chart: { id: 'saved-retry' } })
    } else if (action !== '別タブ') {
      expect(view.result.current.draft.treatmentSummary).not.toBe('保存する文')
    }
  })
})

it('権限エラーの再取得前に書きかけが消えることとコピー操作を案内する', async () => {
  await openCharts()
  fill('最新の来店の施術', '残したい文')
  mocks.friendGet.mockRejectedValue(new ApiError(403, 'x'))
  await saveSupport()
  expect(texts()).toContain('読み込み直すと書きかけは消えます。先にコピーしてください。')
  expect(screen.getByRole('button', { name: '下書きをコピーする' })).toBeTruthy()
})
