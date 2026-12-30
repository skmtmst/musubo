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
  window.history.replaceState({}, '', '/friends/detail?id=friend-1')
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

const say = (..._a: unknown[]) => {}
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
describe('一覧更新と編集の独立', () => {
  it('一覧の更新失敗を表示し再試行しても開いた新規の書きかけは残す', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    mocks.overview.mockRejectedValueOnce(new ApiError(503, 'offline'))
    await saveNoteViaDialog()
    expect(screen.getByText('一覧と毎回の注意を最新にできていません')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' }))
    const box = await screen.findByPlaceholderText(NEW_PLACEHOLDER)
    fireEvent.change(box, { target: { value: '次の来店の書きかけ' } })
    mocks.overview.mockResolvedValue({ success: true, data: makeOverview() })
    fireEvent.click(screen.getByRole('button', { name: /もう一度/ }))
    await settle()
    expect(screen.getByDisplayValue('次の来店の書きかけ')).toBeTruthy()
    expect(screen.queryByText('一覧と毎回の注意を最新にできていません')).toBeNull()
  })
  it('権限の再読込に失敗してもコピーする文を維持する', async () => {
    const reload = vi.spyOn(window.location, 'reload')
    await openCharts(); fill('最新の来店の施術', '再読込でも残す文')
    mocks.friendGet.mockRejectedValue(new ApiError(403, 'forbidden')); await saveSupport()
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' })); await settle()
    const write = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
    fireEvent.click(screen.getByRole('button', { name: '下書きをコピーする' })); await settle()
    expect(write).toHaveBeenCalledWith(expect.stringContaining('再読込でも残す文'))
    expect(reload).not.toHaveBeenCalled()
  })
  it('基本の保存後の読み直し中に離れる時、情報欄の書きかけを確認する', async () => {
    await openInfoDraft(); mocks.fieldsGet.mockReturnValue(new Promise(() => {})); await saveBasic(); const r = await clickTab('history'); say('N1', JSON.stringify(r)); expect(!r.passed && r.dialogs > 0).toBe(true)
  })
  it('基本の保存後の読み直しが失敗した画面から離れる時、情報欄の書きかけを確認する', async () => {
    await openInfoDraft(); mocks.fieldsGet.mockRejectedValue(new ApiError(503, 'x')); await saveBasic(); const r = await clickTab('history'); say('N2', JSON.stringify(r), texts().includes('情報欄を読み込めませんでした')); expect(!r.passed && r.dialogs > 0).toBe(true)
  })
  it('読み直しの失敗後に［もう一度読み込む］で書きかけが戻る', async () => {
    await openInfoDraft(); mocks.fieldsGet.mockRejectedValue(new ApiError(503, 'x')); await saveBasic(); mocks.fieldsGet.mockResolvedValue(fieldsOk('もも', '松本 彩')); fireEvent.click(screen.getAllByRole('button', { name: /もう一度読み込む/ })[0]!); await settle(); expect(screen.getByDisplayValue('こむぎ（書きかけ）')).toBeTruthy()
  })
  it('ほかの人が同じ欄を変えた時、書きかけを残す（保存で何が送られるかを記録）', async () => {
    await openInfoDraft(); mocks.fieldsGet.mockResolvedValue(fieldsOk('ほかの人の値', '松本 彩')); await saveBasic(); expect(screen.getByDisplayValue('こむぎ（書きかけ）')).toBeTruthy()
    say('案内', /ほかの人|更新され/.test(texts())); mocks.fieldsSave.mockClear(); fireEvent.click(screen.getAllByRole('button', { name: '保存する' }).at(-1)!); await settle(); say('N2c', JSON.stringify(mocks.fieldsSave.mock.calls))
  })
  it('ほかの人が別の欄を変えた時、その欄は新しい値になり保存で送らない', async () => {
    await openInfoDraft(); mocks.fieldsGet.mockResolvedValue(fieldsOk('もも', '他人が直した名前')); await saveBasic(); mocks.fieldsSave.mockClear(); fireEvent.click(screen.getAllByRole('button', { name: '保存する' }).at(-1)!); await settle(); expect(mocks.fieldsSave.mock.calls[0]![1]).toEqual({ pet: 'こむぎ（書きかけ）' })
  })
  it('情報欄の保存中に基本の読み直しが並び、書き足しても残る', async () => {
    await openInfoDraft(); const d = defer<unknown>(); const real = mocks.fieldsSave.getMockImplementation(); mocks.fieldsSave.mockImplementation((_f: string, v: Record<string, unknown>) => 'pet' in v ? d.promise : Promise.resolve({ success: true, data: { updated: 1 } })); void real
    fireEvent.click(screen.getAllByRole('button', { name: '保存する' }).at(-1)!); await settle(); await saveBasic(); await settle()
    fireEvent.change(screen.getByDisplayValue('こむぎ（書きかけ）'), { target: { value: 'こむぎ＋書き足し' } }); mocks.fieldsGet.mockResolvedValue(fieldsOk('こむぎ（書きかけ）', '松本 彩')); d.resolve({ success: true, data: { updated: 1 } }); await settle()
    expect(screen.getByDisplayValue('こむぎ＋書き足し')).toBeTruthy()
  })
  for (const next of ['履歴の日', '来店を追加']) it(`注意の保存後の読み直し中に「${next}」を押しても、保存した注意が出る`, async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    mocks.overview.mockImplementation((_f: string, p: { signal?: AbortSignal }) => new Promise((res, rej) => { p.signal?.addEventListener('abort', () => rej(new DOMException('a', 'AbortError'))); setTimeout(() => res({ success: true, data: makeOverview({ items: listItems, selectedChart: latest, note: makeNote({ cautionNote: '注意を直した', lockVersion: 3 }) }) }), 200) }))
    await saveNoteViaDialog(); fireEvent.click(screen.getByRole('button', { name: next === '来店を追加' ? next : /11月の来店メニュー/ })); await act(async () => { await new Promise(r => setTimeout(r, 400)) })
    say('N3', next, '新', texts().includes('注意を直した'), '旧', texts().includes('ジアミン系'), '欄', next === '来店を追加' ? Boolean(screen.queryByPlaceholderText(NEW_PLACEHOLDER)) : Boolean(screen.queryByDisplayValue('11月の施術')))
    expect(texts()).toContain('注意を直した'); expect(texts()).not.toContain('ジアミン系')
  })
  it('注意の保存後に何も押さなければ、保存した注意が出る', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術'); mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ items: listItems, selectedChart: latest, note: makeNote({ cautionNote: '注意を直した', lockVersion: 3 }) }) }); await saveNoteViaDialog(); expect(texts()).toContain('注意を直した')
  })
  it('新規の保存後の読み直し中に［来店を追加］を押しても、保存したカルテが履歴に出る', async () => {
    serverLikeOverview(); render(<Host />); const t = await startNew(); fireEvent.change(t, { target: { value: '新しい施術' } })
    const saved = makeDetail({ id: 'saved', lockVersion: 1, treatmentSummary: '新しい施術', menuSummary: '保存したメニュー', bookingId: null, photos: [] }); mocks.create.mockResolvedValue({ success: true, data: { chart: saved } })
    mocks.overview.mockImplementation((_f: string, p: { signal?: AbortSignal }) => new Promise((res, rej) => { p.signal?.addEventListener('abort', () => rej(new DOMException('a', 'AbortError'))); setTimeout(() => res({ success: true, data: makeOverview({ items: [makeReadableItem({ id: 'saved', menuSummary: '保存したメニュー' }), ...listItems], selectedChart: saved }) }), 200) }))
    await save(); fireEvent.click(screen.getByRole('button', { name: '来店を追加' })); await act(async () => { await new Promise(r => setTimeout(r, 400)) })
    say('履歴に', texts().includes('保存したメニュー'), '読み直しの回数', mocks.overview.mock.calls.length); expect(texts()).toContain('保存したメニュー')
  })
  it('新規の保存後の読み直し中に注意を保存→書き足し→保存で行き止まりにならない', async () => {
    serverLikeOverview(); render(<Host />); const t = await startNew(); fireEvent.change(t, { target: { value: '本文1' } })
    const saved = makeDetail({ id: 'saved', lockVersion: 1, treatmentSummary: '本文1', bookingId: null, photos: [] }); let n = 0
    mocks.create.mockImplementation(async (_f: string, p: { treatmentSummary: string }) => { n += 1; if (n > 1 && p.treatmentSummary !== '本文1') throw new ApiError(409, 'x', 'idempotency_conflict'); return { success: true, data: { chart: saved } } })
    let first = true; const ok = { success: true, data: makeOverview({ items: listItems, selectedChart: saved }) }; mocks.overview.mockImplementation((_f: string, p: never) => first ? (first = false, hang(p)) : Promise.resolve(ok))
    mocks.update.mockResolvedValue({ success: true, data: { chart: { ...saved, lockVersion: 2, treatmentSummary: '本文1＋書き足し' } } }); await save(); await saveNoteViaDialog(); const box = screen.queryByPlaceholderText(NEW_PLACEHOLDER) as HTMLTextAreaElement; say('欄', box?.value, box?.disabled, screen.queryByText(/新規|新しい来店/)?.textContent)
    fireEvent.change(box, { target: { value: '本文1＋書き足し' } }); await save(); say('create', n, 'update', mocks.update.mock.calls.length, texts().match(/保存でき[^。]*。[^。]*。|保存済み[^。]*。/)?.[0]); expect(mocks.update).toHaveBeenCalled(); expect(n).toBe(1)
  })
  for (const kind of ['新規', '更新']) it(`${kind}の保存後の読み直し中に別の日を選び、読み込みに失敗した後の欄`, async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    if (kind === '新規') fireEvent.change(await startNew(), { target: { value: '保存する文' } }); else fill('最新の来店の施術', '保存する文')
    let n = 0; mocks.create.mockImplementation(async (_f: string, p: { treatmentSummary: string }) => { n += 1; if (n > 1 && p.treatmentSummary !== '保存する文') throw new ApiError(409, 'x', 'idempotency_conflict'); return { success: true, data: { chart: { ...savedLatest, id: 'saved', lockVersion: 1 } } } })
    let u = 0; mocks.update.mockImplementation(async (_f: string, _c: string, p: { expectedVersion: number }) => { u += 1; if (u > 1 && p.expectedVersion !== 4) throw Object.assign(new ApiError(409, 'x', 'version_conflict'), { data: { currentRecord: savedLatest, updatedAt: savedLatest.updatedAt } }); return { success: true, data: { chart: savedLatest } } })
    mocks.overview.mockImplementation((_f: string, p: never) => hang(p)); mocks.get.mockRejectedValue(new ApiError(503, 'x')); await save()
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle(); const box = screen.queryByDisplayValue('保存する文') as HTMLTextAreaElement | null; say('N6', kind, '欄', box?.value, '止まる', box?.disabled)
    if (box) { fireEvent.change(box, { target: { value: '保存する文＋追記' } }); await save(); say('N6', kind, 'create', n, 'update', u, texts().match(/(保存できて|ほかの人|別の人|更新されて|更新しました|保存済み)[^。]*。/)?.[0]); expect(screen.getByDisplayValue('保存する文＋追記')).toBeTruthy() }
  })
  it('カルテの下書きを破棄して別タブへ移った後の404に、捨てた文が出ない', async () => {
    const v = await openCharts(); fill('最新の来店の施術', '捨てる文'); const r8 = await clickTab('history'); say('N8', JSON.stringify(r8), JSON.stringify([...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(d => d.textContent)), location.href); fireEvent.click(screen.getAllByRole('button', { name: /保存せず|破棄|移動/ }).at(-1)!); await settle()
    mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=history'); v.rerender(<><ToastHost /><FriendDetailV8 /></>); await settle(); mocks.friendGet.mockRejectedValue(new ApiError(404, 'x')); await saveSupport()
    expect(texts()).toContain('この友だちは見つかりません'); expect(screen.queryByRole('button', { name: '下書きをコピーする' })).toBeNull()
  })
  for (const st of [403, 404]) it(`カルテの書きかけ中の${st}で、書いた文がコピーできる`, async () => {
    await openCharts(); fill('最新の来店の施術', '残したい文'); const write = vi.fn(async () => {}); Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } }); mocks.friendGet.mockRejectedValue(new ApiError(st, 'x')); await saveSupport()
    fireEvent.click(screen.getByRole('button', { name: '下書きをコピーする' })); await settle(); say('N9', JSON.stringify(write.mock.calls)); expect(JSON.stringify(write.mock.calls)).toContain('残したい文'); expect(texts()).not.toContain('松本 彩香')
  })
  it('404の後に別の友だちへ替えると、前の人のコピーが出ない（別の友だちも404）', async () => {
    const v = await openCharts(); fill('最新の来店の施術', 'Aの文'); mocks.friendGet.mockRejectedValue(new ApiError(404, 'x')); await saveSupport(); expect(screen.getByRole('button', { name: '下書きをコピーする' })).toBeTruthy()
    mocks.searchParams.current = new URLSearchParams('id=friend-2&tab=charts'); v.rerender(<><ToastHost /><FriendDetailV8 /></>); expect(screen.queryByRole('button', { name: '下書きをコピーする' })).toBeNull(); await settle(); expect(screen.queryByRole('button', { name: '下書きをコピーする' })).toBeNull()
  })
  it('保存済みのカルテは、読み直し中の404でコピーに出ない', async () => {
    await openCharts(); fill('最新の来店の施術', '保存する文'); mocks.update.mockResolvedValue({ success: true, data: { chart: savedLatest } }); mocks.overview.mockReturnValue(new Promise(() => {})); await save(); mocks.friendGet.mockRejectedValue(new ApiError(404, 'x')); await saveSupport()
    expect(texts()).toContain('この友だちは見つかりません'); expect(screen.queryByRole('button', { name: '下書きをコピーする' })).toBeNull()
  })
  it('書きかけのまま保管し、読み直しが失敗した画面から移れる', async () => {
    await openCharts(); fill('最新の来店の施術', '書きかけ'); mocks.archive.mockResolvedValue({ success: true, data: {} }); mocks.overview.mockRejectedValue(new ApiError(503, 'x'))
    fireEvent.click(screen.getByRole('button', { name: /このカルテを保管する/ })); fireEvent.click(await screen.findByRole('button', { name: '保管する' })); await settle(); const r = await clickTab('history'); say('N10', JSON.stringify(r), texts().includes('カルテを読み込めませんでした')); expect(r.passed || r.dialogs > 0).toBe(true)
  })
  it('保存後の読み直し中に別タブへ移っても止まらず、確認も出ない', async () => {
    await openCharts(); fill('最新の来店の施術', '保存する文'); mocks.update.mockResolvedValue({ success: true, data: { chart: savedLatest } }); mocks.overview.mockReturnValue(new Promise(() => {})); await save(); fireEvent.click(screen.getByRole('button', { name: /保存中/ })); expect(mocks.update).toHaveBeenCalledTimes(1); const r = await clickTab('history'); expect(r).toEqual({ passed: true, dialogs: 0 })
  })
  it('写真のアップロード中は、保存も履歴の移動も通らない。終わった後の保存に写真が入る', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術'); const d = defer<unknown>(); mocks.uploadPhoto.mockReturnValue(d.promise)
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } }); await settle(); expect(mocks.uploadPhoto).toHaveBeenCalled(); fireEvent.click(saveBtn()); fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle(); expect(mocks.update).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled()
    d.resolve({ success: true, data: { photo: makePhoto({ id: 'up-1' }), scanStatus: 'clean' } }); await settle(); mocks.update.mockResolvedValue({ success: true, data: { chart: savedLatest } }); await save(); expect(mocks.update.mock.calls[0]![2].photos.map((p: { id: string }) => p.id)).toEqual(['up-1'])
  })
  it('読み直し中に別の日を選び、続けて別の日を選ぶと、最後に選んだ日だけが開く', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術'); fill('最新の来店の施術', '保存する文'); mocks.update.mockResolvedValue({ success: true, data: { chart: savedLatest } }); const ov = defer<unknown>(); mocks.overview.mockReturnValue(ov.promise); await save()
    const a = defer<unknown>(); mocks.get.mockImplementation((_f: string, id: string) => id === 'chart-older' ? a.promise : Promise.resolve({ success: true, data: { chart: savedLatest } })); fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle(); fireEvent.click(screen.getByRole('button', { name: /最新の来店メニュー/ })); await settle()
    a.resolve({ success: true, data: { chart: older } }); ov.resolve({ success: true, data: makeOverview({ selectedChart: older }) }); await settle(); expect(screen.getByDisplayValue('保存する文')).toBeTruthy(); expect(screen.queryByDisplayValue('11月の施術')).toBeNull(); fill('保存する文', '次'); await save(); expect(mocks.update.mock.calls.at(-1)![2].expectedVersion).toBe(4)
  })
})
