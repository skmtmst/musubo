// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({
  accountId: 'account-1',
  entryReady: true,
  path: '/',
  push: vi.fn(),
  query: '',
  replace: vi.fn(),
  role: 'owner' as string | null,
  staffId: 'staff-1',
  style: 'restaurant' as 'restaurant' | 'standard',
}))

const state = vi.hoisted(() => ({
  arrived: false,
  complete: vi.fn<() => Promise<boolean>>(),
  dismissArrived: vi.fn(),
  draft: false,
  guide: {
    advanceProcedure: vi.fn(),
    anchor: null,
    complete: vi.fn<() => Promise<boolean>>(),
    loading: false,
    pause: vi.fn(),
    pausedAnchor: null,
    phase: 'idle' as string,
    procedureIndex: 1,
    reset: vi.fn(),
    resume: vi.fn(),
    start: vi.fn(),
    startAt: vi.fn(),
    stepKey: null as string | null,
  },
  markStale: vi.fn(),
  precheckGet: vi.fn(),
  precheckSave: vi.fn(),
  published: false,
  refresh: vi.fn(),
  richMenuList: vi.fn(),
  steps: [] as Array<{ done: boolean; href: string; key: string; label: string }>,
  styleSave: vi.fn(),
  trialStatus: vi.fn(),
}))

function createRestaurantSteps(overrides: Partial<Record<string, boolean>> = {}) {
  return [
    { key: 'accounts', label: 'LINEアカウントをつなぐ', href: '/accounts', done: overrides.accounts ?? true },
    { key: 'precheck', label: '事前確認', href: '/?guide=precheck', done: overrides.precheck ?? false },
    { key: 'attributes', label: '卓と席を登録する', href: '/restaurant-test/tables', done: overrides.attributes ?? false },
    { key: 'richMenu', label: 'リッチメニューを選ぶ', href: '/?guide=richMenu', done: overrides.richMenu ?? false },
    { key: 'firstMessage', label: '予約の流れを試す', href: '/?guide=firstMessage', done: overrides.firstMessage ?? false },
  ]
}

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/contexts/account-context', () => ({
  useOptionalAccount: () => ({ selectedAccount: { name: '然カフェ' }, selectedAccountId: nav.accountId }),
}))
vi.mock('@/hooks/use-account-style', () => ({
  ACCOUNT_STYLE_UPDATED: 'musubo:account-style-updated',
  accountStyleUpdated: vi.fn(),
  useAccountStyle: () => ({
    data: { style: nav.style, styleSelected: true, version: 2 },
    reload: vi.fn(),
    stale: false,
    status: 'ready',
  }),
}))
vi.mock('@/lib/staff-role', () => ({
  canManageRole: (role: string | null) => role === 'owner',
  useStaffRole: () => nav.role,
}))
vi.mock('@/lib/staff-identity-state', () => ({
  readStaffIdentity: () => ({ id: nav.staffId }),
}))
vi.mock('@/lib/line-account-entry', () => ({
  isLineAccountEntryReady: () => nav.entryReady,
  resolveLineAccountEntry: vi.fn().mockResolvedValue({ destination: 'dashboard' }),
  subscribeLineAccountEntry: () => () => {},
}))
vi.mock('@/v8/dashboard/public/first-steps-model/index', () => ({
  useFirstSteps: () => ({
    arrived: state.arrived,
    dismissArrived: state.dismissArrived,
    dismissed: false,
    guide: state.guide,
    invalidate: vi.fn(),
    markStale: state.markStale,
    progress: {
      bookingExposure: { availableCapacity: true, publicReservationMenu: true, reservationLink: true },
      richMenuDraft: state.draft,
      richMenuPublished: state.published,
    },
    refresh: state.refresh,
    reload: vi.fn(),
    status: 'ready',
    summary: {
      done: state.steps.filter((step) => step.done).length,
      steps: state.steps,
      total: state.steps.length,
    },
  }),
}))
vi.mock('./guide-overlay', () => ({
  GuideOverlay: ({ active, stepLabel }: { active: boolean; stepLabel: string | null }) =>
    active ? <div data-testid="guide-overlay">{stepLabel}</div> : null,
}))

const WINDOW_MODULES = [
  './guide-precheck',
  './guide-menu-picker',
  './guide-booking-trial',
  './guide-first-message',
  './guide-last-step',
  './guide-publish-menu',
] as const

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  document.body.style.overflow = ''

  nav.accountId = 'account-1'
  nav.entryReady = true
  nav.path = '/'
  nav.query = ''
  nav.role = 'owner'
  nav.staffId = 'staff-1'
  nav.style = 'restaurant'

  state.arrived = false
  state.draft = false
  state.published = false
  state.steps = createRestaurantSteps()
  state.complete = vi.fn(async () => true)
  state.guide = {
    advanceProcedure: vi.fn(),
    anchor: null,
    complete: state.complete,
    loading: false,
    pause: vi.fn(),
    pausedAnchor: null,
    phase: 'idle',
    procedureIndex: 1,
    reset: vi.fn(),
    resume: vi.fn(),
    start: vi.fn(),
    startAt: vi.fn(),
    stepKey: null,
  }
  state.precheckGet.mockResolvedValue({ success: true, data: { answers: null, version: 1 } })
  state.precheckSave.mockImplementation(async (_id: string, answers: unknown, version: number) => ({
    data: { answers, version: version + 1 },
    success: true,
  }))
  state.styleSave.mockResolvedValue({ success: true })
  state.richMenuList.mockResolvedValue({
    data: [
      {
        accountId: 'account-1',
        folderId: null,
        id: 'draft-1',
        isDefaultForAll: false,
        name: '標準メニュー',
        publishingAt: null,
        size: 'full',
        status: 'draft',
        thumbnailR2Key: null,
      },
    ],
    success: true,
  })
  state.trialStatus.mockResolvedValue({
    accountName: '然カフェ',
    completed: false,
    friendUrl: 'https://line.me/R/ti/p/%40shop',
    noticeStalled: false,
    reservation: null,
    steps: { booking: false, friend: true, ledger: false, notice: false },
    verificationPending: false,
  })
})

afterEach(() => {
  cleanup()
  for (const specifier of [...WINDOW_MODULES, '@/lib/restaurant-test-api', '@/lib/api', '@/lib/api/helpers/styles', '@/lib/booking-trial-api', '@/lib/qr-image']) {
    vi.doUnmock(specifier)
  }
  document.body.style.overflow = ''
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

function mockWindowApis() {
  vi.doMock('@/lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/api')>()
    return {
      ...actual,
      api: {
        ...actual.api,
        accountSettings: {
          ...actual.api.accountSettings,
          getSetupPrecheck: state.precheckGet,
          saveSetupPrecheck: state.precheckSave,
        },
        richMenuGroups: {
          ...actual.api.richMenuGroups,
          list: state.richMenuList,
        },
      },
    }
  })
  vi.doMock('@/lib/api/helpers/styles', () => ({
    styleApi: { save: state.styleSave },
  }))
  vi.doMock('@/lib/booking-trial-api', () => ({
    bookingTrialApi: {
      complete: vi.fn(),
      identity: vi.fn().mockResolvedValue({ verificationUrl: 'https://line.me/R/oaMessage/%40shop/?v' }),
      status: state.trialStatus,
    },
  }))
  vi.doMock('@/lib/qr-image', () => ({
    qrToDataURL: vi.fn(async () => 'data:image/png;base64,AAAA'),
  }))
}

async function flushFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  })
}

describe('はじめの設定ガイドの6つの窓の遅延読み込み', () => {
  it('案内中でない通常の画面や吹き出しのみの段では見た目・動きを保ち、6つの窓も restaurant-test-api も読み込まない', async () => {
    const loaded: string[] = []
    for (const specifier of WINDOW_MODULES) {
      vi.doMock(specifier, () => {
        loaded.push(specifier)
        return {}
      })
    }
    vi.doMock('@/lib/restaurant-test-api', () => {
      loaded.push('restaurant-test-api')
      return { restaurantTestApi: {} }
    })

    const { SetupChip } = await import('@/components/shell/setup-chip')
    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    nav.path = '/tags/new'
    const onNormalClick = vi.fn()
    const view = render(
      <GuideHost>
        <SetupChip />
        <main>
          <button type="button" onClick={onNormalClick}>通常の画面操作</button>
        </main>
      </GuideHost>,
    )

    expect(screen.getByRole('link', { name: 'はじめの設定 1/5。はじめの設定を開く' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '通常の画面操作' }))
    expect(onNormalClick).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()

    nav.path = '/restaurant-test/tables'
    state.guide = { ...state.guide, phase: 'active', stepKey: 'attributes' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'attributes', procedureIndex: 1 }, nav.staffId)
    view.rerender(
      <GuideHost>
        <SetupChip />
        <main>
          <button type="button" onClick={onNormalClick}>通常の画面操作</button>
        </main>
      </GuideHost>,
    )
    expect(screen.getByTestId('guide-overlay').textContent).toBe('卓と席を登録する')
    await flushFrame()
    expect(loaded).toEqual([])
  })

  it('案内開始・途中の読み直し・別画面との往復でも窓の順・場所・入力保持と閉じた後のフォーカス復帰を保つ', async () => {
    mockWindowApis()
    let restaurantApiLoads = 0
    vi.doMock('@/lib/restaurant-test-api', () => {
      restaurantApiLoads += 1
      return { restaurantTestApi: { updateReservation: vi.fn() } }
    })

    let releasePrecheckModule!: () => void
    const precheckGate = new Promise<void>((resolve) => {
      releasePrecheckModule = resolve
    })
    vi.doMock('./guide-precheck', async (importOriginal) => {
      await precheckGate
      return importOriginal<typeof import('./guide-precheck')>()
    })

    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    const Shell = () => (
      <GuideHost>
        <main>
          <button type="button">案内を始める口</button>
        </main>
      </GuideHost>
    )

    const view = render(<Shell />)
    const opener = screen.getByRole('button', { name: '案内を始める口' })
    opener.focus()
    expect(document.activeElement).toBe(opener)

    // 1. 案内を開始：チャンク解決がフレームをまたいでも事前確認が開き、再描画・読み直しで入力を失わず、閉じた後は元のボタンへフォーカスを戻す
    state.guide = {
      ...state.guide,
      pause: vi.fn(() => {
        state.guide = { ...state.guide, phase: 'paused' }
      }),
      phase: 'active',
      stepKey: 'precheck',
    }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'precheck', procedureIndex: 1 }, nav.staffId)
    view.rerender(<Shell />)
    await flushFrame()
    await act(async () => {
      releasePrecheckModule()
    })

    const precheckDialog = await screen.findByRole('dialog', { name: '事前確認' })
    const couponGroup = await within(precheckDialog).findByRole('group', { name: /質問 1.*クーポン/ })
    fireEvent.click(within(couponGroup).getByRole('radio', { name: '使う' }))
    expect((within(couponGroup).getByRole('radio', { name: '使う' }) as HTMLInputElement).checked).toBe(true)

    // 裏で案内ホストが再描画・再評価されても入力中の選択を保持する
    view.rerender(<Shell />)
    const rerenderedCouponGroup = within(screen.getByRole('dialog', { name: '事前確認' })).getByRole('group', { name: /質問 1.*クーポン/ })
    expect((within(rerenderedCouponGroup).getByRole('radio', { name: '使う' }) as HTMLInputElement).checked).toBe(true)

    // 閉じた後のフォーカスが開始前のボタンへ戻る
    fireEvent.click(within(precheckDialog).getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存せずに閉じる' }))
    await waitFor(() => expect(state.guide.pause).toHaveBeenCalledTimes(1))
    view.rerender(<Shell />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '事前確認' })).toBeNull())
    expect(document.activeElement).toBe(opener)

    // 2. 案内中に別画面へ移った時は対象画面（/）へ誘導してから窓を順に出し、型選択後は同じ場所で公開確認へ進み、画面読み直し後も同じ窓を出す
    nav.path = '/friends'
    state.steps = createRestaurantSteps({ precheck: true })
    state.guide = { ...state.guide, phase: 'active', stepKey: 'richMenu' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'richMenu', procedureIndex: 1 }, nav.staffId)
    view.rerender(<Shell />)
    expect(nav.push).toHaveBeenCalledWith('/')
    expect(screen.queryByRole('dialog', { name: /リッチメニューを選ぶ/ })).toBeNull()

    nav.path = '/'
    view.rerender(<Shell />)
    const pickerDialog = await screen.findByRole('dialog', { name: /リッチメニューを選ぶ/ })
    fireEvent.click(within(pickerDialog).getAllByRole('button', { name: 'これにする' })[0])
    expect(await screen.findByRole('dialog', { name: 'リッチメニューを公開しますか？' })).toBeTruthy()
    expect(restaurantApiLoads).toBe(0)

    // 途中で画面を再読込（アンマウント→再マウント）した時も同じ段の窓が出る
    view.unmount()
    state.draft = true
    const reloaded = render(<Shell />)
    expect(await screen.findByRole('dialog', { name: 'リッチメニューを公開しますか？' })).toBeTruthy()

    // 3. 予約の流れを試す段に入ると restaurant-test-api も窓と一緒に読み込まれる
    state.draft = false
    state.steps = createRestaurantSteps({ attributes: true, precheck: true, richMenu: true })
    state.guide = { ...state.guide, phase: 'active', stepKey: 'firstMessage' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'firstMessage', procedureIndex: 1 }, nav.staffId)
    reloaded.rerender(<Shell />)
    expect(await screen.findByRole('dialog', { name: /予約の流れを試す/ })).toBeTruthy()
    expect(restaurantApiLoads).toBe(1)
  })

  it('窓の読み込み中は最初の描画からモーダル枠で背面操作を防ぎ、読み込み完了前後で枠の寸法が変わらない', async () => {
    mockWindowApis()
    let resolvePicker!: (value: typeof import('./guide-menu-picker')) => void
    const pickerOriginalPromise = vi.importActual<typeof import('./guide-menu-picker')>('./guide-menu-picker')
    vi.doMock('./guide-menu-picker', () => new Promise<typeof import('./guide-menu-picker')>((resolve) => {
      resolvePicker = resolve
    }))

    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    state.guide = { ...state.guide, phase: 'active', stepKey: 'richMenu' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'richMenu', procedureIndex: 1 }, nav.staffId)

    const onBackgroundClick = vi.fn()
    render(
      <GuideHost>
        <main>
          <button type="button" onClick={onBackgroundClick}>背面の操作ボタン</button>
        </main>
      </GuideHost>,
    )

    // チャンク未解決の最初の描画からモーダル枠・背面スクロール停止・読み込み状態が揃っている
    const loadingDialog = screen.getByRole('dialog', { name: '案内を読み込んでいます' })
    expect(loadingDialog.getAttribute('aria-modal')).toBe('true')
    expect(loadingDialog.querySelector('[data-list-state="loading"]')).toBeTruthy()
    expect(document.body.style.overflow).toBe('hidden')

    const loadingWidth = loadingDialog.style.getPropertyValue('--dialog-design-width')
    const loadingMinHeight = loadingDialog.style.getPropertyValue('--dialog-design-min-height')
    const loadingLayout = loadingDialog.getAttribute('data-design-layout')
    expect(loadingWidth).toBe('860px')
    expect(loadingMinHeight).toBe('726px')
    expect(loadingLayout).toBe('stacked-picker')

    // フォーカスがモーダル内に閉じ込められ、Tab で背面ボタンへ抜けない
    await flushFrame()
    const backgroundButton = screen.getByRole('button', { name: '背面の操作ボタン' })
    expect(loadingDialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(loadingDialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(backgroundButton)

    // 背面の幕（overlay）が張られており、背面クリックにならない
    const overlay = loadingDialog.parentElement as HTMLElement
    expect(overlay).toBeTruthy()
    expect(onBackgroundClick).not.toHaveBeenCalled()

    // チャンク解決後の本物の窓でも同じ幅・最小高さ・レイアウト指定のまま切り替わる
    const pickerActual = await pickerOriginalPromise
    await act(async () => {
      resolvePicker(pickerActual)
    })
    const loadedDialog = await screen.findByRole('dialog', { name: /リッチメニューを選ぶ/ })
    expect(loadedDialog.style.getPropertyValue('--dialog-design-width')).toBe(loadingWidth)
    expect(loadedDialog.style.getPropertyValue('--dialog-design-min-height')).toBe(loadingMinHeight)
    expect(loadedDialog.getAttribute('data-design-layout')).toBe(loadingLayout)
  })

  it('一時的な通信失敗で窓を読めなかった時は黙って消えず進み具合も済みにせず、共通の「もう一度読み込む」で復帰できる', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    mockWindowApis()
    let attempts = 0
    const completeActualPromise = vi.importActual<typeof import('./guide-last-step')>('./guide-last-step')
    vi.doMock('./guide-last-step', async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('Temporary network failure')
      }
      return completeActualPromise
    })

    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    state.arrived = true
    state.steps = createRestaurantSteps({
      accounts: true,
      attributes: true,
      firstMessage: true,
      precheck: true,
      richMenu: true,
    })
    state.guide = { ...state.guide, phase: 'active', stepKey: 'firstMessage' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'firstMessage', procedureIndex: 1 }, nav.staffId)

    render(
      <GuideHost>
        <main>
          <button type="button">背景ボタン</button>
        </main>
      </GuideHost>,
    )

    // 失敗しても黙って案内が消えず、モーダル内で共通の「もう一度読み込む」が出る
    const errorDialog = await screen.findByRole('dialog', { name: '案内を読み込めませんでした' })
    expect(errorDialog.getAttribute('aria-modal')).toBe('true')
    expect(within(errorDialog).getByRole('alert')).toBeTruthy()
    const retryButton = within(errorDialog).getByRole('button', { name: 'もう一度読み込む' })
    expect(retryButton).toBeTruthy()

    // 失敗しただけで進み具合を「済み」にしたり先へ進めたりしない
    expect(state.complete).not.toHaveBeenCalled()
    expect(state.dismissArrived).not.toHaveBeenCalled()
    expect(state.guide.advanceProcedure).not.toHaveBeenCalled()

    // 「もう一度読み込む」で再取得し、本物の完了窓へ復帰できる
    fireEvent.click(retryButton)
    const recoveredDialog = await screen.findByRole('dialog', { name: /はじめの設定が完了しました/ })
    expect(reload).not.toHaveBeenCalled()
    expect(attempts).toBe(2)
    fireEvent.click(within(recoveredDialog).getByRole('button', { name: 'ダッシュボードへ' }))
    await waitFor(() => expect(state.complete).toHaveBeenCalledTimes(1))
  })

  it('配備後に窓の部品が毎回 ChunkLoadError で失敗する時は自動再読込せず、未保存の入力を守った上で画面ごと読み込み直す', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    mockWindowApis()
    let attempts = 0
    vi.doMock('./guide-precheck', async () => {
      attempts += 1
      const chunkError = new Error('Loading chunk guide-precheck failed.')
      chunkError.name = 'ChunkLoadError'
      throw chunkError
    })

    const { useUnsavedGuard } = await import('@/lib/use-unsaved-guard')
    const { UnsavedLeaveDialog } = await import('@/lib/unsaved-leave-dialog')
    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    function DirtyEditor() {
      const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty: true })
      return (
        <main>
          <label>
            タグ名
            <input defaultValue="書きかけの入力" />
          </label>
          <UnsavedLeaveDialog open={leaveTarget !== null} onConfirm={confirmLeave} onCancel={cancelLeave} />
        </main>
      )
    }

    state.guide = { ...state.guide, phase: 'active', stepKey: 'precheck' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'precheck', procedureIndex: 1 }, nav.staffId)

    render(
      <GuideHost>
        <DirtyEditor />
      </GuideHost>,
    )

    const errorDialog = await screen.findByRole('dialog', { name: '案内を読み込めませんでした' })
    expect(reload).not.toHaveBeenCalled()
    expect(attempts).toBe(1)

    // 未保存の入力がある画面では黙って読み込み直さず離脱確認を出し、「編集を続ける」で入力を保つ
    fireEvent.click(within(errorDialog).getByRole('button', { name: 'もう一度読み込む' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    expect(reload).not.toHaveBeenCalled()
    expect(attempts).toBe(1)

    fireEvent.click(within(confirmDialog).getByRole('button', { name: '編集を続ける' }))
    expect(reload).not.toHaveBeenCalled()
    expect((screen.getByLabelText('タグ名') as HTMLInputElement).value).toBe('書きかけの入力')

    // もう一度押して「保存せずに移る」を選んだときだけ画面ごと読み込み直す
    fireEvent.click(within(screen.getByRole('dialog', { name: '案内を読み込めませんでした' })).getByRole('button', { name: 'もう一度読み込む' }))
    const secondConfirm = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    fireEvent.click(within(secondConfirm).getByRole('button', { name: '保存せずに移る' }))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(attempts).toBe(1)
  })

  it('通信が切れている間に ChunkLoadError になった時は、もう一度読み込むでブラウザの切断画面へ飛ばさずその場で取り直す', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    let online = false
    let failChunk = true
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => online,
    })
    mockWindowApis()
    let attempts = 0
    const precheckActualPromise = vi.importActual<typeof import('./guide-precheck')>('./guide-precheck')
    vi.doMock('./guide-precheck', async () => {
      attempts += 1
      if (failChunk) {
        const chunkError = new Error('Loading chunk guide-precheck failed.')
        chunkError.name = 'ChunkLoadError'
        throw chunkError
      }
      return precheckActualPromise
    })

    const { useUnsavedGuard } = await import('@/lib/use-unsaved-guard')
    const { UnsavedLeaveDialog } = await import('@/lib/unsaved-leave-dialog')
    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    function DirtyEditor() {
      const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty: true })
      return (
        <main>
          <label>
            タグ名
            <input defaultValue="通信切断中の入力" />
          </label>
          <UnsavedLeaveDialog open={leaveTarget !== null} onConfirm={confirmLeave} onCancel={cancelLeave} />
        </main>
      )
    }

    state.guide = { ...state.guide, phase: 'active', stepKey: 'precheck' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'precheck', procedureIndex: 1 }, nav.staffId)

    render(
      <GuideHost>
        <DirtyEditor />
      </GuideHost>,
    )

    const errorDialog = await screen.findByRole('dialog', { name: '案内を読み込めませんでした' })
    expect(attempts).toBe(1)

    // オフラインのまま押しても画面全体の reload は呼ばず、離脱確認も出さずにその場で再取得する
    fireEvent.click(within(errorDialog).getByRole('button', { name: 'もう一度読み込む' }))
    const stillOfflineDialog = await screen.findByRole('dialog', { name: '案内を読み込めませんでした' })
    expect(reload).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
    expect((screen.getByLabelText('タグ名') as HTMLInputElement).value).toBe('通信切断中の入力')
    expect(attempts).toBe(2)

    // まだ navigator.onLine が false と判定されている瞬間でも、その場の再取得でチャンクが届けば同じ画面のまま復帰できる
    failChunk = false
    fireEvent.click(within(stillOfflineDialog).getByRole('button', { name: 'もう一度読み込む' }))
    expect(await screen.findByRole('dialog', { name: '事前確認' })).toBeTruthy()
    expect(reload).not.toHaveBeenCalled()
    expect(attempts).toBe(3)
    online = true
  })

  it('完了の窓が失敗した時の「閉じる」は通信中の二度押しや Escape 連打を防ぎ、1回だけ完了記録を送る', async () => {
    mockWindowApis()
    vi.doMock('./guide-last-step', async () => {
      const chunkError = new Error('Loading chunk guide-last-step failed.')
      chunkError.name = 'ChunkLoadError'
      throw chunkError
    })

    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    let resolveComplete!: (saved: boolean) => void
    state.arrived = true
    state.steps = createRestaurantSteps({
      accounts: true,
      attributes: true,
      firstMessage: true,
      precheck: true,
      richMenu: true,
    })
    state.complete = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveComplete = (saved) => {
            if (saved) state.guide = { ...state.guide, phase: 'done' }
            resolve(saved)
          }
        }),
    )
    state.dismissArrived = vi.fn(() => {
      state.arrived = false
    })
    state.guide = { ...state.guide, complete: state.complete, phase: 'active', stepKey: 'firstMessage' }
    writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'firstMessage', procedureIndex: 1 }, nav.staffId)

    const Shell = () => (
      <GuideHost>
        <main>
          <button type="button">管理画面の操作</button>
        </main>
      </GuideHost>
    )

    const view = render(<Shell />)
    const errorDialog = await screen.findByRole('dialog', { name: '案内を読み込めませんでした' })
    const closeButton = within(errorDialog).getByRole('button', { name: '閉じる' }) as HTMLButtonElement

    fireEvent.click(closeButton)
    fireEvent.click(closeButton)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.mouseDown(errorDialog.parentElement as HTMLElement)

    expect(state.complete).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(closeButton.disabled).toBe(true))

    await act(async () => {
      resolveComplete(true)
    })
    expect(state.dismissArrived).toHaveBeenCalledTimes(1)
    view.rerender(<Shell />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '案内を読み込めませんでした' })).toBeNull())
  })

  it.each(['escape', 'backdrop', 'close-button', 'offline-save-failure'] as const)(
    '完了の窓が毎回失敗しても %s で閉じられ、管理画面が押せないまま残らない',
    async (mode) => {
      mockWindowApis()
      vi.doMock('./guide-last-step', async () => {
        const chunkError = new Error('Loading chunk guide-last-step failed.')
        chunkError.name = 'ChunkLoadError'
        throw chunkError
      })

      const { writeGuideEngineState } = await import('./guide-engine')
      const { GuideHost } = await import('./guide-host')

      state.arrived = true
      state.steps = createRestaurantSteps({
        accounts: true,
        attributes: true,
        firstMessage: true,
        precheck: true,
        richMenu: true,
      })
      state.complete = vi.fn(async () => {
        if (mode === 'offline-save-failure') return false
        state.guide = { ...state.guide, phase: 'done' }
        return true
      })
      state.dismissArrived = vi.fn(() => {
        state.arrived = false
      })
      state.guide = { ...state.guide, complete: state.complete, phase: 'active', stepKey: 'firstMessage' }
      writeGuideEngineState(nav.accountId, { phase: 'active', stepKey: 'firstMessage', procedureIndex: 1 }, nav.staffId)

      const onBackgroundClick = vi.fn()
      const Shell = () => (
        <GuideHost>
          <main>
            <button type="button" onClick={onBackgroundClick}>管理画面の操作</button>
          </main>
        </GuideHost>
      )

      const view = render(<Shell />)
      const errorDialog = await screen.findByRole('dialog', { name: '案内を読み込めませんでした' })
      expect(document.body.style.overflow).toBe('hidden')
      expect(state.complete).not.toHaveBeenCalled()

      if (mode === 'escape') {
        fireEvent.keyDown(document, { key: 'Escape' })
      } else if (mode === 'backdrop') {
        fireEvent.mouseDown(errorDialog.parentElement as HTMLElement)
      } else {
        fireEvent.click(within(errorDialog).getByRole('button', { name: '閉じる' }))
      }

      await waitFor(() => expect(state.complete).toHaveBeenCalledTimes(1))
      if (mode !== 'offline-save-failure') {
        expect(state.dismissArrived).toHaveBeenCalledTimes(1)
      }
      view.rerender(<Shell />)
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '案内を読み込めませんでした' })).toBeNull())
      expect(document.body.style.overflow).toBe('')
      fireEvent.click(screen.getByRole('button', { name: '管理画面の操作' }))
      expect(onBackgroundClick).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    { expected: 'pause', modulePath: './guide-precheck', stepKey: 'precheck', style: 'restaurant' as const },
    { expected: 'pause', modulePath: './guide-menu-picker', stepKey: 'richMenu', style: 'restaurant' as const },
    { expected: 'pause', modulePath: './guide-booking-trial', stepKey: 'firstMessage', style: 'restaurant' as const },
    { expected: 'pause', modulePath: './guide-first-message', stepKey: 'firstMessage', style: 'standard' as const },
    { draft: true, expected: 'advance', modulePath: './guide-publish-menu', stepKey: 'richMenu', style: 'restaurant' as const },
  ])(
    '残りの5つの窓（$modulePath）も毎回失敗するときに閉じる操作で元の窓と同じ $expected になり閉じられる',
    async ({ draft = false, expected, modulePath, stepKey, style }) => {
      mockWindowApis()
      vi.doMock(modulePath, async () => {
        const chunkError = new Error(`Loading chunk ${modulePath} failed.`)
        chunkError.name = 'ChunkLoadError'
        throw chunkError
      })

      const { writeGuideEngineState } = await import('./guide-engine')
      const { GuideHost } = await import('./guide-host')

      nav.style = style
      state.draft = draft
      state.guide = {
        ...state.guide,
        advanceProcedure: vi.fn(() => {
          state.guide = { ...state.guide, phase: 'paused' }
        }),
        pause: vi.fn(() => {
          state.guide = { ...state.guide, phase: 'paused' }
        }),
        phase: 'active',
        stepKey,
      }
      writeGuideEngineState(nav.accountId, { phase: 'active', procedureIndex: 1, stepKey }, nav.staffId)

      const Shell = () => (
        <GuideHost>
          <main>
            <button type="button">通常操作</button>
          </main>
        </GuideHost>
      )

      const view = render(<Shell />)
      const errorDialog = await screen.findByRole('dialog', { name: '案内を読み込めませんでした' })
      fireEvent.click(within(errorDialog).getByRole('button', { name: '閉じる' }))

      if (expected === 'pause') {
        expect(state.guide.pause).toHaveBeenCalledTimes(1)
        expect(state.guide.advanceProcedure).not.toHaveBeenCalled()
      } else {
        expect(state.guide.advanceProcedure).toHaveBeenCalledTimes(1)
        expect(state.guide.pause).not.toHaveBeenCalled()
      }
      view.rerender(<Shell />)
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '案内を読み込めませんでした' })).toBeNull())
    },
  )

  it('公開の確認の窓で読み込み中に「閉じる」を押した時も元の窓と同じく次の手順へ進む', async () => {
    mockWindowApis()
    vi.doMock('./guide-publish-menu', () => new Promise<typeof import('./guide-publish-menu')>(() => {}))

    const { writeGuideEngineState } = await import('./guide-engine')
    const { GuideHost } = await import('./guide-host')

    state.draft = true
    state.guide = { ...state.guide, phase: 'active', stepKey: 'richMenu' }
    writeGuideEngineState(nav.accountId, { phase: 'active', procedureIndex: 1, stepKey: 'richMenu' }, nav.staffId)

    render(
      <GuideHost>
        <main />
      </GuideHost>,
    )

    const loadingDialog = screen.getByRole('dialog', { name: '案内を読み込んでいます' })
    fireEvent.click(within(loadingDialog).getByRole('button', { name: '閉じる' }))
    expect(state.guide.advanceProcedure).toHaveBeenCalledTimes(1)
    expect(state.guide.pause).not.toHaveBeenCalled()
  })
})
