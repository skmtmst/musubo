// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
/*
 * 設定 › SNS 連携の画面（★`設定SNS連携_複数接続_第1段_v10.pen` の F1〜F8 が正本）。
 * 守るのは BEHAVIOR.md に書いた決めごと：
 *  - 段の頭に「連携 n個（契約枠 m個）」と［接続を追加する］を出す（接続が無いときは状態の札）。
 *  - 接続は一覧の行で出し、つなぎ直す・解除するは行の操作（`RowMenu`）の中。
 *  - 未接続は公式ロゴつきの［Google アカウントを接続する］／［Instagram をつなぐ］。ページを選ぶ段は出さない。
 *  - Instagram はつなぐ前の案内の窓をはさみ、［Instagram へ進む］でログインへ進む。
 *  - 「設定がありません」は注記だけ。押せないボタンは置かない。
 *  - 閲覧のみは操作を消さず、押せない状態にして理由を添える（F8・AGENTS.md §15）。
 *  - 解除は F6 の確認の小窓をはさみ、いまの版の番号を渡す。
 *  - 戻り先 `?instagram=connected|failed` の帯。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstagramConnectionStatus, SnsConnectionPorts } from '@line-crm/shared'
import type { GoogleConnection, GoogleConnectionData } from '@/lib/restaurant-google-api'
import SnsSettingsPage from './sns'

/** 閲覧のみに添える理由（sns.tsx の LOCKED_REASON と同じ文）。 */
const LOCKED_REASON = 'オーナーか管理者だけが接続を変更できます'
/** 閲覧のみの帯（この画面だけの言い回し）。 */
const READ_ONLY_NOTICE = '閲覧のみの権限です。接続の追加・解除・主連携の変更はオーナーか管理者だけができます。'

const fixture = vi.hoisted(() => {
  /** `@/lib/api` の ApiError と同じ形。画面は `status === 409` で版の競合を見分ける。 */
  class MockApiError extends Error {
    status: number
    constructor(status: number, message = '') {
      super(message)
      this.status = status
    }
  }
  return {
    googleConnection: vi.fn(),
    googleConnections: vi.fn(),
    igConnections: vi.fn(),
    googleConnectStart: vi.fn(),
    googleSelectLocation: vi.fn(),
    googleDisconnect: vi.fn(),
    igConnection: vi.fn(),
    igStart: vi.fn(),
    igDisconnect: vi.fn(),
    igRefresh: vi.fn(),
    snsPorts: vi.fn(),
    snsSetPrimary: vi.fn(),
    ApiError: MockApiError,
    replace: vi.fn(),
    role: { value: 'owner' as string | null },
    style: { value: 'restaurant' as string },
    search: { value: '' },
    account: { selected: 'acc-1', accounts: [] as Array<{ id: string; name?: string }> },
    selectAccount: vi.fn(),
  }
})

vi.mock('@/lib/restaurant-google-api', () => ({
  restaurantGoogleApi: { connection: fixture.googleConnection, connections: fixture.googleConnections, connectStart: fixture.googleConnectStart, selectLocation: fixture.googleSelectLocation, disconnect: fixture.googleDisconnect },
}))

vi.mock('@/lib/api', () => ({
  api: {
    instagram: {
      connection: fixture.igConnection,
      connections: fixture.igConnections,
      start: fixture.igStart,
      disconnect: fixture.igDisconnect,
      refresh: fixture.igRefresh,
    },
    snsConnections: {
      get: fixture.snsPorts,
      setGooglePrimary: fixture.snsSetPrimary,
    },
  },
  ApiError: fixture.ApiError,
  /* 開店準備ガイドの入れ物が、はじめにやることの実測（コース・担当・出来事）を通る。 */
  bookingApi: { listMenus: vi.fn(), listStaff: vi.fn(), getSettings: vi.fn() },
  eventsApi: { listEvents: vi.fn() },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: fixture.replace }),
  usePathname: () => '/settings/sns',
  useSearchParams: () => new URLSearchParams(fixture.search.value),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fixture.account.selected, accounts: fixture.account.accounts, setSelectedAccountId: fixture.selectAccount }),
}))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ status: 'ready', data: { style: fixture.style.value } }),
}))
vi.mock('@/lib/use-running-version', () => ({ useRunningVersion: () => ({ detail: { deploy_env: 'staging' }, statusText: '稼働版を確認' }) }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: vi.fn(async () => ({ success: true, data: [{ id: 'acc-1', name: '移行前の店' }, { id: 'acc-2', name: '移行先の店' }] })) }))

vi.mock('@/lib/staff-role', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => fixture.role.value,
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
}))

vi.mock('@/components/shell/page-chrome', () => ({
  useSettingsNavInline: () => true,
  usePageTitle: () => {},
  usePageCrumbs: () => {},
  useHideSettingsNav: () => { throw new Error('SNS連携では設定メニューを隠さない') },
}))

function googleData(): GoogleConnectionData {
  return {
    success: true,
    store: { id: 'store-1', name: '見本 本店', lineAccountId: 'acc-1' },
    connection: { status: 'disconnected', locationTitle: null },
    candidates: [],
    summary: {
      unrepliedCount: 0, draftCount: 0, attentionCount: 0, newCount: 0,
      storedCount: 0, postsAttentionCount: 0, syncStale: false,
    },
    writeEnabled: true,
    oauthConfigured: true,
    aiAvailable: false,
    permissions: { canManageConnection: true, canPublishReply: true },
  }
}

function status(state: InstagramConnectionStatus['state'], connection?: InstagramConnectionStatus['connection']): InstagramConnectionStatus {
  return { state, replyEnabled: false, ...(connection ? { connection } : {}) }
}

const CONNECTED = {
  /* 接続そのものの id。画面には出さないが、操作の宛先としてAPIへ渡す。 */
  id: 'igc-1',
  pageId: 'page-1',
  instagramId: 'ig-1',
  pageName: '見本 カフェ',
  username: 'sample_shop',
  expiresAt: '2026-12-31T00:00:00.000Z',
  dataAccessExpiresAt: null,
  version: 3,
  syncedAt: '2026-10-07T01:00:00.000Z',
}

/**
 * 契約枠・主連携・請求の段（`GET /api/settings/sns/connections`）の返事。
 * 契約枠は両サービス共通の1つの数。金額は画面で数え直さないので、ここでも増分は入れない。
 */
function portsData(overrides: Partial<SnsConnectionPorts> = {}): { success: true; data: SnsConnectionPorts } {
  return {
    success: true,
    data: {
      lineAccountId: 'acc-1',
      contracted: 1,
      counts: { googleBusiness: 0, instagram: 0 },
      linkedSlots: 0,
      billing: null,
      googleConnections: [],
      primaryVersion: 1,
      ...overrides,
    },
  }
}

beforeEach(() => {
  /* 既定は「契約枠の記録が無い LINEアカウント」（404）。口が入る前と同じ表示になることを保つ。 */
  fixture.snsPorts.mockRejectedValue(new fixture.ApiError(404, 'not_found'))
})

function setup(state: InstagramConnectionStatus['state'], connection?: InstagramConnectionStatus['connection']) {
  fixture.googleConnection.mockResolvedValue(googleData())
  fixture.igConnection.mockResolvedValue({ success: true, data: status(state, connection) })
  render(<SnsSettingsPage />)
}

/* Googleのカードにも同じことば（「未接続」など）が出るので、カードの中だけを見る。 */
function igCard() {
  return within(screen.getByRole('region', { name: 'Instagram' }))
}

function googleCard() {
  return within(screen.getByRole('region', { name: 'Google ビジネス' }))
}

/* つなぎ直す・解除するは行の操作（「<接続の名前>の操作」）の中。 */
async function openIgMenu() {
  fireEvent.click(await igCard().findByRole('button', { name: '@sample_shopの操作' }))
}

/* 既定は「一覧の口がまだ無い配備先」。その場合も1件ぶんの返事から1行を出して画面を止めない。
   複数行を見る試験だけが、この既定を上書きして一覧の返事を渡す。 */
beforeEach(() => {
  fixture.googleConnections.mockRejectedValue(new Error('not found'))
  fixture.igConnections.mockRejectedValue(new Error('not found'))
  vi.spyOn(window, 'open').mockReturnValue({ opener: null, closed: false, close: vi.fn(), location: { replace: vi.fn() } } as unknown as Window)
})

afterEach(() => {
  cleanup()
  fixture.role.value = 'owner'
  fixture.style.value = 'restaurant'
  fixture.search.value = ''
  fixture.account.selected = 'acc-1'
  fixture.account.accounts = []
  vi.resetAllMocks()
})

describe('Instagram のカード（★v7 F1・F2・F7・F8）', () => {

  it('認可が切れているときも行として出し、対処の1行と行の中の［もう一度つなぐ］でつなぎ直せる', async () => {
    setup('expired', CONNECTED)

    expect((await screen.findAllByText('接続の異常')).length).toBeGreaterThan(0)
    expect(igCard().getByText('接続が切れています。もう一度つなぐと、元どおり使えます。').getAttribute('data-tone')).toBe('danger')
    // 直せる状態の行は絵（v7 F1）のとおり行の中に出す。Instagram の言葉は「もう一度つなぐ」。
    expect(igCard().getAllByRole('button', { name: 'つなぎ直す' }).length).toBeGreaterThan(0)
    await openIgMenu()
    // 同じ操作は「⋯」に重ねない。残るのは解除だけ。
    expect(screen.queryByRole('menuitem', { name: 'つなぎ直す' })).toBeNull()
    expect(screen.getAllByRole('menuitem', { name: '解除する' }).length).toBeGreaterThan(0)
  })

  it.each(['disconnected', 'expired'] as const)('%s の閲覧のみも操作を押せない状態で置き、口を呼ばない', async (state) => {
    fixture.role.value = verifiedStaffRole('staff')
    setup(state, state === 'expired' ? CONNECTED : undefined)

    await screen.findByText(READ_ONLY_NOTICE)
    if (state === 'expired') {
      const menu = await igCard().findByRole('button', { name: '@sample_shopの操作' })
      expect(menu.getAttribute('aria-disabled')).toBe('true')
    } else {
      const connect = await igCard().findByRole('button', { name: '接続する' })
      expect(connect.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(connect)
    }
    expect(igCard().getAllByText(LOCKED_REASON).length).toBeGreaterThan(0)
    expect(fixture.igStart).not.toHaveBeenCalled()
  })

  it('［Instagram をつなぐ］はつなぐ前の案内の窓を開き、確かめること3つを出す（まだログインへ進まない）', async () => {
    setup('disconnected')

    fireEvent.click(await igCard().findByRole('button', { name: '接続する' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Instagramをつなぐ前に' }))
    expect(dialog.getByText('別タブでInstagramにログインし、接続を許可してください。')).toBeTruthy()
    expect(dialog.getByText('ビジネスまたはクリエイターアカウントが必要です。')).toBeTruthy()
    expect(dialog.getByText(/DM の許可をオン/)).toBeTruthy()
    expect(fixture.igStart).not.toHaveBeenCalled()

    fireEvent.click(dialog.getByRole('button', { name: '戻る' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fixture.igStart).not.toHaveBeenCalled()
  })

  it('契約枠の中の追加は料金の確認をはさまず、案内の窓の［Instagram へ進む］で認可へ進み、処理中は操作を止める', async () => {
    let rejectStart!: (reason: Error) => void
    fixture.igStart.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectStart = reject }))
    setup('disconnected')

    fireEvent.click(await igCard().findByRole('button', { name: '接続する' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Instagramをつなぐ前に' }))
    // 料金の確認の小窓は出さない（契約枠の中・要件 §4-1）。
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const proceed = dialog.getByRole('button', { name: 'Instagramへ進む' })
    fireEvent.click(proceed)
    expect(fixture.igStart).toHaveBeenCalledTimes(1)
    fireEvent.click(proceed)
    expect(fixture.igStart).toHaveBeenCalledTimes(1)
    // 1件目は「増やす」ではなく今までどおりの接続開始（add を付けない）。
    expect(fixture.igStart).toHaveBeenCalledWith('acc-1', { connectionId: null, add: false })

    rejectStart(new Error('offline'))
    // 失敗は開いている窓の中に出す。
    expect(await screen.findByText('Instagram のログイン画面を開けませんでした。もう一度お試しください。')).toBeTruthy()
    expect(igCard().getByText(/個人のアカウントは接続できません/)).toBeTruthy()
    expect(fixture.igDisconnect).not.toHaveBeenCalled()
  })

  it('DM の許可が無い接続は札を変えず、対処の1行と行の中の［もう一度つなぐ］を出す', async () => {
    fixture.igStart.mockResolvedValue({ success: true, data: { url: 'https://example.test/ig', expiresAt: '' } })
    fixture.googleConnection.mockResolvedValue(googleData())
    fixture.igConnection.mockResolvedValue({ success: true, data: { ...status('connected', CONNECTED), dmReconnectRequired: true } })
    render(<SnsSettingsPage />)

    const remedy = await igCard().findByText('DM の許可がありません。もう一度つないで、DM の許可をオンにしてください。')
    expect(remedy.getAttribute('data-tone')).toBe('warn')
    expect(igCard().getByText('接続済み')).toBeTruthy()
    fireEvent.click(igCard().getByRole('button', { name: 'つなぎ直す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Instagramへ進む' }))
    await waitFor(() => expect(fixture.igStart).toHaveBeenCalledWith('acc-1', { connectionId: 'igc-1', add: undefined }))
  })

  it('許可がそろっている接続には対処の1行を出さない', async () => {
    setup('connected', CONNECTED)

    expect(await igCard().findByText('接続済み')).toBeTruthy()
    expect(igCard().queryByText(/DM の許可がありません/)).toBeNull()
    expect(igCard().queryByRole('button', { name: 'つなぎ直す' })).toBeNull()
  })
})

describe('Instagram の案内の窓と LINEアカウントの切り替え', () => {
  it('窓を開いたあとに LINEアカウントを切り替えると窓は消え、古い［Instagram へ進む］を押しても進まない', async () => {
    fixture.account.accounts = [{ id: 'acc-1', name: '移行前の店' }, { id: 'acc-2', name: '移行先の店' }]
    fixture.igStart.mockResolvedValue({ success: true, data: { url: 'https://example.test/ig', expiresAt: '' } })
    fixture.googleConnection.mockResolvedValue(googleData())
    fixture.igConnection.mockResolvedValue({ success: true, data: status('disconnected') })
    const view = render(<SnsSettingsPage />)

    fireEvent.click(await igCard().findByRole('button', { name: '接続する' }))
    const staleProceed = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Instagramへ進む' })
    fixture.account.selected = 'acc-2'
    view.rerender(<SnsSettingsPage />)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(staleProceed)
    expect(fixture.igStart).not.toHaveBeenCalled()

    // 元の LINEアカウントへ戻しても、前の窓はよみがえらない。
    fixture.account.selected = 'acc-1'
    view.rerender(<SnsSettingsPage />)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(staleProceed)
    expect(fixture.igStart).not.toHaveBeenCalled()
  })
})


/*
 * 接続が2つ以上あるときに操作先を取り違えないための決めごと。
 * 画面の見た目は v10 のまま。変えたのは「どの接続を相手にするか」を口へ渡すところだけ。
 * 既定の1件に任せると、2件目の行を押しても先頭の接続が繋ぎ直され／解除される。
 */
describe('行の操作は押した行の接続をAPIへ渡す（複数接続・v10 F1・F2）', () => {
  /** 先頭ではない2件目の接続。id も版も先頭（igc-1・版3）と変える。 */
  const IG_SECOND = {
    id: 'igc-2',
    pageId: 'page-2',
    instagramId: 'ig-2',
    pageName: '見本 2号店',
    username: 'sample_shop_2',
    expiresAt: '2026-12-31T00:00:00.000Z',
    dataAccessExpiresAt: null,
    version: 7,
    syncedAt: '2026-10-08T01:00:00.000Z',
  }

  it('Instagram の［もう一度つなぐ］は行の接続IDを渡し、追加の指示は付けない', async () => {
    fixture.igStart.mockResolvedValue({ success: true, data: { url: 'https://example.test/ig', expiresAt: '' } })
    setup('expired', IG_SECOND)

    fireEvent.click((await igCard().findAllByRole('button', { name: 'つなぎ直す' }))[0])
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Instagramへ進む' }))

    // つなぎ直しは「増やす」ではないので追加の指示は付かない（mode=add を送らない）。
    await waitFor(() => expect(fixture.igStart).toHaveBeenCalledWith('acc-1', { connectionId: 'igc-2', add: undefined }))
  })

  it('送信通知を購読できなかった接続に案内を出す', async () => {
    fixture.googleConnection.mockResolvedValue(googleData())
    fixture.igConnection.mockResolvedValue({ success: true, data: { ...status('connected', CONNECTED), echoSubscription: 'unavailable' } })
    render(<SnsSettingsPage />)
    expect(await igCard().findByText('送信の知らせを受け取れていません。つなぎ直すと受け取れることがあります。')).toBeTruthy()
  })
})

/*
 * 一覧の口から2件目の行を出すところ。承認済みデザイン v10 の F1 `tIRy5`・F2 `VH2Ga` は
 * Google・Instagram とも「連携 2個」の一覧で、行の数だけが増える。
 * 札・ことば・並びは v10 のままで、契約枠の数は別の担当の口が入るまで既定値。
 */
describe('一覧の口の返事を2行として出す（受入条件1・v10 F1・F2）', () => {
  const GOOGLE_TWO: GoogleConnection[] = [
    {
      id: 'gc-1',
      confirmationRevision: 4,
      status: 'connected',
      googleAccountEmail: 'shop@example.com',
      locationName: 'locations/1',
      locationTitle: '見本 本店',
      lastSyncedAt: '2026-10-07T01:00:00.000Z',
    },
    {
      id: 'gc-2',
      confirmationRevision: 5,
      status: 'connected',
      googleAccountEmail: 'shop@example.com',
      locationName: 'locations/2',
      locationTitle: '見本 2号店',
      lastSyncedAt: '2026-10-08T01:00:00.000Z',
    },
  ]

  const IG_TWO = {
    state: 'connected' as const,
    connections: [
      { ...CONNECTED, state: 'connected' as const },
      {
        id: 'igc-2',
        state: 'expired' as const,
        pageId: 'page-2',
        instagramId: 'ig-2',
        pageName: '見本 2号店',
        username: 'sample_shop_2',
        expiresAt: '2026-12-31T00:00:00.000Z',
        dataAccessExpiresAt: null,
        version: 7,
        syncedAt: '2026-10-08T01:00:00.000Z',
      },
    ],
  }

  /** 一覧の口が両方そろっている配備先。1件ぶんの返事は先頭の接続を指す。 */
  function setupTwo() {
    fixture.googleConnection.mockResolvedValue({
      ...googleData(),
      connection: { id: 'gc-1', confirmationRevision: 4, status: 'connected', locationName: 'locations/1', locationTitle: '見本 本店' },
    })
    fixture.googleConnections.mockResolvedValue({ success: true, store: googleData().store, connections: GOOGLE_TWO })
    fixture.igConnection.mockResolvedValue({ success: true, data: status('connected', CONNECTED) })
    fixture.igConnections.mockResolvedValue({ success: true, data: IG_TWO })
    render(<SnsSettingsPage />)
  }

  /* カードには注記の箇条書きも入るので、接続の行だけを目印で拾う。 */
  async function connectionRows(service: 'google' | 'instagram'): Promise<HTMLElement[]> {
    const card = screen.getByRole('region', { name: service === 'google' ? 'Google ビジネス' : 'Instagram' })
    await waitFor(() => expect(card.querySelectorAll('[data-connection-id]').length).toBeGreaterThan(0))
    return Array.from(card.querySelectorAll<HTMLElement>('[data-connection-id]'))
  }

  it('Instagram は2行出て、札は行ごと。期限切れの行だけ［もう一度つなぐ］が行の中に出る', async () => {
    setupTwo()

    const rows = await connectionRows('instagram')
    expect(rows.map((row) => row.getAttribute('data-connection-id'))).toEqual(['ig-1', 'ig-2'])
    expect(within(rows[0]!).getByText('接続済み')).toBeTruthy()
    expect(within(rows[1]!).getByText('接続の異常')).toBeTruthy()
    expect(within(rows[0]!).queryByRole('button', { name: 'つなぎ直す' })).toBeNull()
    expect(within(rows[1]!).getByRole('button', { name: 'つなぎ直す' })).toBeTruthy()
    expect(igCard().getByText('連携 2個（契約枠 1個）')).toBeTruthy()
  })
})

describe('契約枠・主連携・請求の口（★v9 F3・F4／GET /api/settings/sns/connections）', () => {

  /** 接続済みのGoogle 1件（主連携の札を見るため id を揃える）。 */
  function connectedGoogle(id = 'conn-1') {
    return {
      ...googleData(),
      connection: { status: 'connected' as const, id, locationName: 'locations/1', locationTitle: '然カフェ 本店' },
    }
  }

  it('請求の段が取れると、枠を超える追加で料金の確認をはさむ', async () => {
    fixture.snsPorts.mockResolvedValue(portsData({
      contracted: 1,
      counts: { googleBusiness: 0, instagram: 1 },
      billing: { kind: 'trialing' },
    }))
    setup('connected', CONNECTED)

    /* 広い画面と細い画面の両方に出るので先頭を押す（F2）。 */
    const add = await igCard().findAllByRole('button', { name: '接続を追加する' })
    expect(add[0].getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(add[0])

    // 無料期間中（trialing）は F4。認可画面へは確認してから進む。
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText('追加料金はかかりません')).toBeTruthy()
    expect(fixture.igStart).not.toHaveBeenCalled()
  })
})



describe('Instagram のログインから戻ったときの帯', () => {

  it('種類の分からない失敗はプロアカウントでのログインを確かめてもらい、［もう一度つなぐ］で案内の窓を開く', async () => {
    fixture.search.value = 'instagram=failed'
    setup('disconnected')

    expect(await screen.findByText('Instagram とつなげませんでした。ビジネスアカウント（またはクリエイターアカウント）でログインして、もう一度お試しください。')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'つなぎ直す' }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText(/ビジネスまたはクリエイター/)).toBeTruthy()
    // 窓を開いただけではログインへ進まない。
    expect(fixture.igStart).not.toHaveBeenCalled()
  })

  it('閲覧のみには［もう一度つなぐ］を押せない状態で置き、窓を開かない', async () => {
    fixture.role.value = verifiedStaffRole('staff')
    fixture.search.value = 'instagram=failed&instagram_code=instagram_login_denied'
    setup('disconnected')

    expect(await screen.findByText('Instagram の画面で許可されませんでした。もう一度つないで、許可してください。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'つなぎ直す' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('DM の受信設定が失敗したときは原因を案内する', async () => {
    fixture.search.value = 'instagram=failed&instagram_code=instagram_webhook_subscription_failed'
    setup('disconnected')
    expect(await screen.findByText('DM を受け取る設定ができませんでした。少し時間をおいて、もう一度つないでください。')).toBeTruthy()
  })

  // その他の診断情報は画面に出さず、通常の失敗案内を保つ。
  it('プロアカウントでない失敗は切り替えの対処を出し、手がかりの種類名や詳細は出さない', async () => {
    fixture.search.value = 'instagram=failed&instagram_code=instagram_business_account_required&instagram_detail=GET+v21.0%2Fme%2Faccounts+status%3D400&instagram_scopes=pages_show_list&instagram_pages=1%2F0%2F1'
    setup('disconnected')

    expect(await screen.findByText('個人のアカウントはつなげません。Instagram アプリでプロアカウントに切り替えてから、もう一度つないでください。')).toBeTruthy()
    expect(screen.queryByText(/instagram_business_account_required/)).toBeNull()
    expect(screen.queryByText(/status=400/)).toBeNull()
  })
})

afterEach(() => { verifiedStaffRole(null) })
