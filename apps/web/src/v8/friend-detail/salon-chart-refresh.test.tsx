// @vitest-environment happy-dom
import React from 'react'
import { requestUnsavedAction } from '@/lib/unsaved-action'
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
import FriendDetailV8 from './detail'
import { useFriendDetail } from './use-friend-detail'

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
function Host({ bookingId = null as string | null, onDraftCopy = undefined as ((text: string) => void) | undefined }) {
  const [target, setTarget] = React.useState<string | null>(bookingId)
  return <><ToastHost /><SalonChartTab onDraftCopy={onDraftCopy} friendId="friend-1" accountId="acc-salon" initialChartId={null} initialBookingId={target} onClearUrlTarget={() => setTimeout(() => setTarget(null), 0)} /></>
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
describe('読み直しと保存内容の保護', () => {
  for (const [status, name] of [[404, '削除された友だち'], [403, '権限を失った友だち']] as const) it(`${name}を、読み直しの後も表示し続けない`, async () => {
    const dialog = await openDetail()
    mocks.friendGet.mockRejectedValue(new ApiError(status, 'x'))
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await settle()
    expect(texts()).not.toContain('松本 彩香')
  })
  it('友だちを替えた最初の描画に前の人が出ない・書きかけが移らない', async () => {
    serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    const view = render(<FriendDetailV8 />); await screen.findByDisplayValue('最新の来店の施術'); fill('最新の来店の施術', '書きかけA')
    const late = defer<unknown>(); mocks.friendGet.mockImplementation((id: string) => id === 'friend-1' ? late.promise : new Promise(() => {}))
    mocks.searchParams.current = new URLSearchParams('id=friend-2&tab=charts'); view.rerender(<FriendDetailV8 />)
    expect(texts()).not.toContain('松本 彩香'); expect(screen.queryByDisplayValue('書きかけA')).toBeNull()
    await settle(); expect(texts()).not.toContain('松本 彩香')
  })
  it('友だちを替えた後に、前の人の読み直しが届いても出ない', async () => {
    const dialog = await openDetail(); const late = defer<unknown>()
    mocks.friendGet.mockImplementation((id: string) => id === 'friend-1' ? late.promise : Promise.resolve({ success: true, data: person(id) }))
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await settle()
    mocks.searchParams.current = new URLSearchParams('id=friend-2&tab=charts'); cleanup(); const v = render(<FriendDetailV8 />); await settle()
    late.resolve({ success: true, data: person('friend-1') }); await settle(); expect(texts()).not.toContain('松本 彩香'); v.unmount()
  })
  it('読み直しが成功すれば、新しい友だちの内容に替わる', async () => {
    const dialog = await openDetail(); mocks.friendGet.mockResolvedValue({ success: true, data: { ...person('friend-1'), displayName: '新しい名前' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await settle()
    expect(texts()).toContain('新しい名前'); expect(screen.getByDisplayValue('書きかけの施術')).toBeTruthy()
  })
  it('保存後の読み直しが失敗した画面から、ほかのタブへ移れる', async () => {
    serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts')
    render(<FriendDetailV8 />); await screen.findByDisplayValue('最新の来店の施術'); fill('最新の来店の施術', '保存する文')
    mocks.update.mockResolvedValue({ success: true, data: { chart: { ...latest, treatmentSummary: '保存する文', lockVersion: 4 } } })
    mocks.overview.mockRejectedValue(new ApiError(503, 'x')); await save()
    expect(texts()).toContain('一覧と毎回の注意を最新にできていません')
    const link = document.querySelector('a[href*="tab=history"]')!
    const passed = fireEvent.click(link); await settle()
    expect(passed).toBe(true)
    const leave = vi.fn(); act(() => requestUnsavedAction(leave)); expect(leave).toHaveBeenCalledOnce()
  })
  it('別の日を保管した後、前に保存した日へ飛ばず最新を出す', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    fill('最新の来店の施術', 'x'); mocks.update.mockResolvedValue({ success: true, data: { chart: latest } }); await save()
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    mocks.archive.mockResolvedValue({ success: true, data: {} }); mocks.overview.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /このカルテを保管する/ })); fireEvent.click(await screen.findByRole('button', { name: '保管する' })); await settle()
    expect(mocks.overview.mock.calls[0]![1].chartId).toBeNull()
  })
  it('保存した日をそのまま保管した後の読み直し先', async () => {
    serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
    fill('最新の来店の施術', 'x'); mocks.update.mockResolvedValue({ success: true, data: { chart: latest } }); await save()
    mocks.archive.mockResolvedValue({ success: true, data: {} }); mocks.overview.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /このカルテを保管する/ })); fireEvent.click(await screen.findByRole('button', { name: '保管する' })); await settle()
    expect(mocks.overview.mock.calls[0]![1].chartId).toBeNull()
  })
  it('結果不明（保存済み）→429→書き足しで行き止まりにならない', async () => {
    serverLikeOverview(); render(<Host />); await startNew(); let n = 0
    mocks.create.mockImplementation(async (_f: string, p: { treatmentSummary: string }) => { n += 1
      if (n === 1) throw new ApiError(503, 'x'); if (n === 2) throw new ApiError(429, 'x')
      if (p.treatmentSummary !== '本文1') throw new ApiError(409, 'x', 'idempotency_conflict')
      return { success: true, data: { chart: makeDetail({ id: 'saved', lockVersion: 1, bookingId: null, photos: [], ...p }), replayed: true } } })
    for (const v of ['本文1', '本文2', '本文3']) { fireEvent.change(screen.getByPlaceholderText(NEW_PLACEHOLDER), { target: { value: v } }); await save() }
    expect(texts()).toContain('保存済みのカルテを確認しました')
    expect(screen.queryByRole('button', { name: 'この予約のカルテを開く' })).toBeNull()
  })
  it('注意の保存後の読み直しが長引いても、ほかのタブへ移れる', async () => {
    serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts'); render(<FriendDetailV8 />); await screen.findByDisplayValue('最新の来店の施術')
    mocks.overview.mockReturnValue(new Promise(() => {})); await saveNoteViaDialog()
    const passed = fireEvent.click(document.querySelector('a[href*="tab=history"]')!); await settle()
    const shown = screen.queryAllByRole('dialog').length + screen.queryAllByRole('alertdialog').length; expect(passed).toBe(true); expect(shown).toBe(0)
    const leave = vi.fn(); act(() => requestUnsavedAction(leave)); expect(leave).toHaveBeenCalledOnce()
  })
  it('照合で他の人の更新が入った帯のまま何度保存しても上書きせず、最新を読めばその記録が開く', async () => {
    const other = makeDetail({ id: 'saved', lockVersion: 2, treatmentSummary: '別の人の文', bookingId: null, photos: [] }); serverLikeOverview({ saved: other, 'chart-latest': latest, 'chart-older': older }); render(<Host />); await startNew()
    let n = 0; mocks.create.mockImplementation(async (_f: string, p: { treatmentSummary: string }) => { n += 1; if (n === 1) throw new ApiError(503, 'x'); if (p.treatmentSummary !== '本文1') throw new ApiError(409, 'x', 'idempotency_conflict'); return { success: true, data: { chart: other, replayed: true } } })
    for (const v of ['本文1', '本文2', '本文3']) { fireEvent.change(screen.getByPlaceholderText(NEW_PLACEHOLDER), { target: { value: v } }); await save() }
    expect(mocks.update).not.toHaveBeenCalled(); expect(screen.getByDisplayValue('本文3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /最新を読み込んで続ける/ })); await settle(); const alt = within(document.body).queryByRole('button', { name: /保存せず|破棄/ }); if (alt) { fireEvent.click(alt); await settle() }
    expect(screen.getByDisplayValue('別の人の文')).toBeTruthy()
  })
  it('削除された友だちにタグを付けようとした後も、表示し続けない', async () => {
    mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=timeline'); render(<FriendDetailV8 />); await screen.findAllByText('松本 彩香'); await settle()
    mocks.addTag.mockRejectedValue(new ApiError(404, 'x')); mocks.friendGet.mockRejectedValue(new ApiError(404, 'x')); mocks.tagsList.mockResolvedValue({ success: true, data: [{ id: 't1', name: 'VIP', color: '#888' }, { id: 't2', name: '常連', color: '#888' }] })
    const bs = screen.getAllByRole('button').filter(b => /^編集/.test(b.textContent ?? '')); for (const b of bs) { fireEvent.click(b); await settle(); if (screen.queryAllByRole('dialog').some(d => /常連/.test(d.textContent ?? ''))) break; const c = screen.queryAllByRole('button', { name: /キャンセル|閉じる/ })[0]; if (c) { fireEvent.click(c); await settle() } } await settle(); console.log('R13', screen.queryAllByRole('dialog').map(d => d.textContent?.slice(0, 120)))
    const d = screen.getAllByRole('dialog').at(-1)!; const opt = within(d).queryAllByText('常連')[0]; if (opt) fireEvent.click(opt); await settle(); const ok = within(d).queryByRole('button', { name: /保存|決定|付ける/ }); if (ok) fireEvent.click(ok); await settle()
    expect(mocks.addTag).toHaveBeenCalled(); expect(texts()).not.toContain('松本 彩香')
  })
  for (const via of ['左の基本情報を保存', '対照：対応状況を保存']) it(`情報欄を書いている途中で、${via}しても残る`, async () => {
    mocks.chatGet.mockResolvedValue({ success: true, data: chat }); mocks.chatUpdate.mockResolvedValue({ success: true, data: { ...chat, revision: 2 } })
    mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=info'); render(<FriendDetailV8 />)
    fireEvent.change(await screen.findByDisplayValue('もも'), { target: { value: 'こむぎ（書きかけ）' } })
    if (via.startsWith('左')) {
      const basic = document.querySelector('section[aria-label="基本"]') as HTMLElement; fireEvent.click(within(basic).getByRole('button', { name: /編集/ })); await settle()
      fireEvent.change(within(basic).getAllByRole('textbox')[0]!, { target: { value: '松本 彩' } }); fireEvent.click(within(basic).getByRole('button', { name: '保存する' }))
    } else { fireEvent.click(screen.getByRole('button', { name: '個別操作' })); fireEvent.click(await screen.findByRole('menuitem', { name: '対応状況を編集' })); await settle(); fireEvent.click(within(screen.getByRole('dialog', { name: '対応・メモを編集' })).getByRole('button', { name: '保存する' })) }
    await settle(); console.log('R14', via, mocks.fieldsSave.mock.calls.map(c => JSON.stringify(c[1])), '確認の窓', screen.queryAllByRole('dialog').length)
    expect(screen.queryByDisplayValue('こむぎ（書きかけ）')).toBeTruthy()
  })
})

it('注意の書きかけがある間はタブの移動を確認する', async () => {
  serverLikeOverview(); mocks.searchParams.current = new URLSearchParams('id=friend-1&tab=charts'); render(<FriendDetailV8 />)
  await screen.findByDisplayValue('最新の来店の施術')
  fireEvent.click(screen.getByRole('button', { name: '編集する' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '入力中の注意' } })
  const leave = vi.fn()
  act(() => requestUnsavedAction(leave))
  expect(leave).not.toHaveBeenCalled()
  expect(screen.getByText('保存していない変更があります')).toBeTruthy()
})

it('照合した保存先で編集を続ける時は予約を開く操作を外す', async () => {
  const stored = makeDetail({ id: 'saved', lockVersion: 1, treatmentSummary: '送信本文', bookingId: 'bk-old', photos: [] })
  serverLikeOverview({ saved: stored, 'chart-latest': latest })
  render(<Host bookingId="bk-old" />); await screen.findByPlaceholderText(NEW_PLACEHOLDER)
  mocks.create.mockRejectedValueOnce(new ApiError(503, 'offline'))
  fireEvent.change(screen.getByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '送信本文' } }); await save()
  mocks.overview.mockResolvedValue({ success: true, data: makeOverview({ selectedChart: stored, items: [makeReadableItem({ id: stored.id, bookingId: stored.bookingId })] }) })
  mocks.create.mockRejectedValueOnce(new ApiError(409, 'exists', 'booking_chart_already_exists'))
  await save()
  expect(screen.getByRole('button', { name: 'この予約のカルテを開く' })).toBeTruthy()
  // 予約の照合先を持つ状態から、同じ保存の再送結果で編集へ移る。
  mocks.create.mockRejectedValueOnce(new ApiError(409, 'exists', 'idempotency_conflict')).mockImplementationOnce(async (_friend, input) => ({ success: true, data: { chart: { ...stored, ...input }, replayed: true } }))
  fireEvent.change(screen.getByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '追記本文' } }); await save()
  expect(screen.getByDisplayValue('追記本文')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'この予約のカルテを開く' })).toBeNull()
})

it('情報欄の読み直しは編集中の欄を残し、未編集の欄を最新にする', async () => {
  const hook = renderHook(() => useFriendDetail('friend-1', 'acc-salon', 'info'))
  await waitFor(() => expect(hook.result.current.fieldsStatus).toBe('ready'))
  act(() => hook.result.current.setValues(prev => ({ ...prev, pet: '入力中' })))
  mocks.fieldsGet.mockResolvedValue({ success: true, data: { hiddenPersonalCount: 0, items: [
    { id: 'name', name: '名前', type: 'text', value: '最新の名前', status: 'active' },
    { id: 'pet', name: 'ペット', type: 'text', value: '別の人が保存した値', status: 'active' },
  ] } })
  await act(async () => { await hook.result.current.loadFields() })
  expect(hook.result.current.values).toEqual({ name: '最新の名前', pet: '入力中' })
  await act(async () => { await hook.result.current.loadFields() })
  expect(hook.result.current.values.pet).toBe('入力中')
})

for (const destination of ['new', 'older', 'saved'] as const) it(`保存後の読み直し中は入力を止め、移動先 ${destination} を保つ`, async () => {
  serverLikeOverview(); render(<Host />); await screen.findByDisplayValue('最新の来店の施術')
  fill('最新の来店の施術', '保存する文')
  const saved = { ...latest, treatmentSummary: '保存する文', lockVersion: 4 }
  mocks.update.mockResolvedValue({ success: true, data: { chart: saved } })
  const late = defer<unknown>(); mocks.overview.mockReturnValue(late.promise)
  fireEvent.click(saveBtn()); await settle()
  expect((screen.getByDisplayValue('保存する文') as HTMLTextAreaElement).disabled).toBe(true)
  const leave = vi.fn(); act(() => requestUnsavedAction(leave)); expect(leave).toHaveBeenCalledOnce()
  if (destination === 'new') {
    fireEvent.click(screen.getByRole('button', { name: '来店を追加' })); await settle()
    fireEvent.change(screen.getByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '新しい来店の入力' } })
  } else if (destination === 'older') {
    fireEvent.click(screen.getByRole('button', { name: /11月の来店メニュー/ })); await settle()
    expect(screen.getByDisplayValue('11月の施術')).toBeTruthy()
  }
  late.resolve({ success: true, data: makeOverview({ items: listItems, selectedChart: saved }) }); await settle()
  expect(screen.getByDisplayValue(destination === 'new' ? '新しい来店の入力' : destination === 'older' ? '11月の施術' : '保存する文')).toBeTruthy()
})

it('情報欄の保存中に別の読み直しが完了しても保存失敗時の入力を保つ', async () => {
  const hook = renderHook(() => useFriendDetail('friend-1', 'acc-salon', 'info'))
  await waitFor(() => expect(hook.result.current.fieldsStatus).toBe('ready'))
  act(() => hook.result.current.setValues(prev => ({ ...prev, pet: '未保存の入力' })))
  const pending = defer<unknown>(); mocks.fieldsSave.mockReturnValue(pending.promise)
  let saving!: Promise<void>; act(() => { saving = hook.result.current.saveFields() })
  await act(async () => { await hook.result.current.loadFields() })
  expect(hook.result.current.values.pet).toBe('未保存の入力')
  await act(async () => { pending.reject(new ApiError(503, 'offline')); await saving })
  expect(hook.result.current.values.pet).toBe('未保存の入力')
})

it('保存せずに移る時はコピー用の下書きも空にする', async () => {
  const copy = vi.fn(); serverLikeOverview(); const view = render(<Host onDraftCopy={copy} />)
  await screen.findByDisplayValue('最新の来店の施術'); fill('最新の来店の施術', '破棄する本文')
  await waitFor(() => expect(copy.mock.lastCall?.[0]).toContain('破棄する本文'))
  const leave = vi.fn(); act(() => requestUnsavedAction(() => { leave(); view.unmount() }))
  fireEvent.click(screen.getByRole('button', { name: '保存せずに移る' }))
  expect(leave).toHaveBeenCalledOnce()
  expect(copy.mock.lastCall?.[0]).toBe('')
})

it('新規保存の読み直し中は欄を止めたまま画面を離れられる', async () => {
  serverLikeOverview(); render(<Host />); await startNew()
  fireEvent.change(screen.getByPlaceholderText(NEW_PLACEHOLDER), { target: { value: '新規本文' } })
  const stored = makeDetail({ id: 'saved', treatmentSummary: '新規本文', photos: [] })
  mocks.create.mockResolvedValue({ success: true, data: { chart: stored } })
  const late = defer<unknown>(); mocks.overview.mockReturnValue(late.promise)
  fireEvent.click(saveBtn()); await settle()
  expect((screen.getByDisplayValue('新規本文') as HTMLTextAreaElement).disabled).toBe(true)
  const leave = vi.fn(); act(() => requestUnsavedAction(leave)); expect(leave).toHaveBeenCalledOnce()
  late.resolve({ success: true, data: makeOverview({ selectedChart: stored }) }); await settle()
  expect((screen.getByDisplayValue('新規本文') as HTMLTextAreaElement).disabled).toBe(false)
})
