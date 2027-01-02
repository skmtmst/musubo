// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
  はじめの設定の札と途中からの再開はどの画面でも出し、ガイドの中身を出す画面だけで毎回読み直す。
  札だけの画面をもう一度開いた時は、同じタブで少し前に読んだ値を使い、開いた時の読み込みを省く。
*/

const nav = vi.hoisted(() => ({ path: '/tags', accountId: 'acc-1', role: 'owner', push: vi.fn(), replace: vi.fn() }))
const net = vi.hoisted(() => ({
  gettingStarted: vi.fn(),
  guideGet: vi.fn(),
  guideSave: vi.fn(),
  styleGet: vi.fn(),
  ecConnector: vi.fn(),
  googleConnection: vi.fn(),
  googleProfile: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: nav.accountId, loading: false }),
  useOptionalAccount: () => ({ selectedAccountId: nav.accountId, selectedAccount: { basicId: '@test' }, refreshAccounts: vi.fn() }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => nav.role,
  useStaffIdentity: () => ({ id: 'staff-1', role: nav.role, readOnly: nav.role === 'viewer' }),
}))
vi.mock('@/lib/staff-identity-state', async (original) => ({
  ...await original<typeof import('@/lib/staff-identity-state')>(),
  readStaffIdentity: () => ({ id: 'staff-1', role: nav.role }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      gettingStarted: {
        ...actual.api.gettingStarted,
        get: net.gettingStarted,
        guide: { ...actual.api.gettingStarted.guide, get: net.guideGet, save: net.guideSave },
      },
      ecCommerce: { ...actual.api.ecCommerce, connector: net.ecConnector },
    },
  }
})
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: net.styleGet } }))
vi.mock('@/lib/restaurant-google-api', () => ({
  restaurantGoogleApi: { connection: net.googleConnection, profile: net.googleProfile },
}))

import { SetupChip } from '@/components/shell/setup-chip'
import { announceApiMutation, API_MUTATION_SUCCEEDED } from '@/lib/api/transport/mutation-events'
import { markLineAccountEntryReady } from '@/lib/line-account-entry'
import { clearCommonCaches } from '@/lib/common-caches'
import { writeGuideEngineState } from './guide-engine'
import { GuideHost, SETUP_SNAPSHOT_MAX_AGE_MS } from './guide-host'
import { useSharedGuide } from './guide-shared'

/** 6段のうち済みの数を決めて返す。accounts と featureSet は常に済みで、どちらも画面の数には入らない。 */
function stepsPayload(done: number, dismissed = false) {
  const keys = ['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage']
  return {
    success: true,
    data: {
      dismissed,
      steps: keys.map((key, index) => ({ key, state: index < done ? 'done' : 'todo', href: key === 'firstMessage' ? '/chats' : `/${key}`, reason: null })),
    },
  }
}

const accounts: Record<string, number> = {}
let clearEntries: Array<() => void> = []

function Shell() {
  return <GuideHost><SetupChip /><div>作業画面</div></GuideHost>
}

/** 店を切り替える（入室の確認が済んだ店だけが進み具合を読める）。 */
function switchTo(accountId: string) {
  nav.accountId = accountId
  act(() => { clearEntries.push(markLineAccountEntryReady(accountId)) })
}

/** 同じタブで画面を開き直す（モジュールの控えは残し、画面は作り直す）。 */
function reopen(path: string) {
  cleanup()
  nav.path = path
  return render(<Shell />)
}

beforeEach(() => {
  vi.useRealTimers()
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearEntries = [markLineAccountEntryReady('acc-1')]
  nav.path = '/tags'
  nav.accountId = 'acc-1'
  nav.role = 'owner'
  nav.push.mockClear()
  nav.replace.mockClear()
  accounts['acc-1'] = 2
  accounts['acc-2'] = 4
  net.gettingStarted.mockReset().mockImplementation(async (accountId: string) => stepsPayload(accounts[accountId]))
  net.guideGet.mockReset().mockResolvedValue({ success: true, data: { phase: 'idle', stepKey: null, procedureIndex: 1 } })
  net.guideSave.mockReset().mockImplementation(async (_accountId: string, input: unknown) => ({ success: true, data: input }))
  net.styleGet.mockReset().mockResolvedValue({ success: true, data: { style: 'standard', styleSelected: true, version: 1 } })
  net.ecConnector.mockReset().mockResolvedValue({ success: true, data: { configured: false, connector: null, health: null } })
  net.googleConnection.mockReset().mockImplementation(async (accountId: string) => ({ success: true, store: { lineAccountId: accountId }, connection: { status: 'disconnected', locationName: null } }))
  net.googleProfile.mockReset().mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
  for (const clear of clearEntries) clear()
  vi.useRealTimers()
})

describe('札だけの画面では同じタブの前の読み込みを使う', () => {
  it('札だけの画面を開き直しても数は出し、進み具合と業種の設定を読み直さない', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    expect(net.gettingStarted).toHaveBeenCalledTimes(1)
    expect(net.googleConnection).not.toHaveBeenCalled()

    reopen('/friends')
    expect(await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })).toBeTruthy()
    expect(net.gettingStarted).toHaveBeenCalledTimes(1)
    expect(net.googleConnection).not.toHaveBeenCalled()
  })

  it('ガイドの中身を出す画面では開くたびに読み直す', async () => {
    net.styleGet.mockResolvedValue({ success: true, data: { style: 'ec', styleSelected: true, version: 1 } })
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/5。はじめの設定を開く' })
    accounts['acc-1'] = 3

    for (const [index, path] of ['/', '/getting-started', '/accounts'].entries()) {
      reopen(path)
      await waitFor(() => expect(net.gettingStarted).toHaveBeenCalledTimes(index + 2))
      await waitFor(() => expect(net.googleConnection).toHaveBeenCalledTimes(index + 2))
    }
  })

  it('前の読み込みから時間がたっていたら読み直す', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    const now = Date.now()
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now + SETUP_SNAPSHOT_MAX_AGE_MS + 1)
    try {
      accounts['acc-1'] = 3
      reopen('/friends')
      await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })
      expect(net.gettingStarted).toHaveBeenCalledTimes(2)
    } finally { spy.mockRestore() }
  })

  it('保存した直後は控えを捨て、読み直しの結果の数を札に出し、もう一度開いても新しい数のまま', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    accounts['acc-1'] = 3
    act(() => { window.dispatchEvent(new CustomEvent(API_MUTATION_SUCCEEDED, { detail: { accountId: 'acc-1' } })) })
    /* 保存の合図を受けたその場で控えを捨てる（読み直しの前に開き直しても古い数を使わない）。 */
    expect(Object.keys(window.sessionStorage).filter(key => key.includes('acc-1'))).toEqual([])
    await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })

    reopen('/friends')
    expect(await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })).toBeTruthy()
    expect(net.gettingStarted).toHaveBeenCalledTimes(2)
  })

  it('保存の合図の直後にもう一度開いた時は、読み直しが終わる前でも古い数を使わない', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    accounts['acc-1'] = 3
    act(() => { window.dispatchEvent(new CustomEvent(API_MUTATION_SUCCEEDED, { detail: { accountId: 'acc-1' } })) })
    reopen('/friends')
    await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })
    expect(screen.queryByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })).toBeNull()
  })

  it('店を切り替えた直後に前の店の数を出さず、その店の数だけを出す', async () => {
    const view = render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    let resolveSecond!: (value: unknown) => void
    net.gettingStarted.mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve }))

    switchTo('acc-2')
    view.rerender(<Shell />)
    expect(screen.queryByRole('link', { name: /はじめの設定 1\/5/ })).toBeNull()
    await act(async () => { resolveSecond(stepsPayload(4)) })
    await screen.findByRole('link', { name: 'はじめの設定 2/4。はじめの設定を開く' })

    /* 前の店へ戻した直後も、その店の控えの数だけを出す。 */
    switchTo('acc-1')
    view.rerender(<Shell />)
    expect(screen.queryByRole('link', { name: /はじめの設定 3\/5/ })).toBeNull()
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
  })

  it('ログアウトなどで共通の控えを捨てたら、次に開いた時は読み直す', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    clearCommonCaches()
    reopen('/friends')
    await waitFor(() => expect(net.gettingStarted).toHaveBeenCalledTimes(2))
  })
})

describe('途中からの再開', () => {
  it('一時停止中の札ははじめの設定へ案内し、そこで再開したら進み具合を読み直す', async () => {
    writeGuideEngineState('acc-1', { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 } })
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    reopen('/friends')
    const chip = await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    expect(chip.getAttribute('href')).toBe('/getting-started')
    expect(net.gettingStarted).toHaveBeenCalledTimes(1)

    reopen('/getting-started')
    const resume = await screen.findByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })
    fireEvent.click(resume)
    await waitFor(() => expect(net.guideSave).toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active', stepKey: 'attributes' })))
    await waitFor(() => expect(net.gettingStarted).toHaveBeenCalledTimes(2))
    expect(nav.push).toHaveBeenCalledWith('/attributes')
  })
  it('標準スタイルで対象外のhoursのまま一時停止していた場合に再開すると、4項目の未完了段へ移る', async () => {
    nav.path = '/getting-started'
    writeGuideEngineState('acc-1', { phase: 'paused', stepKey: 'hours', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'paused', stepKey: 'hours', procedureIndex: 1 } })
    render(<Shell />)
    const resume = await screen.findByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })
    fireEvent.click(resume)
    await waitFor(() => expect(net.guideSave).toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active', stepKey: 'attributes' })))
    expect(nav.push).toHaveBeenCalledWith('/attributes')
  })

  it('ガイド実行中の案内を、標準でもECでも「はじめの設定ガイド」と読み上げる（黒い帯は出さない）', async () => {
    nav.path = '/attributes'
    writeGuideEngineState('acc-1', { phase: 'active', stepKey: 'attributes', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'active', stepKey: 'attributes', procedureIndex: 1 } })
    render(<Shell />)
    expect(await screen.findByRole('region', { name: 'はじめの設定ガイド' })).toBeTruthy()
    expect(document.querySelector('[data-guide-bar]')).toBeNull()

    net.styleGet.mockResolvedValue({ success: true, data: { style: 'ec', styleSelected: true, version: 1 } })
    reopen('/ec-commerce')
    expect(await screen.findByRole('region', { name: 'はじめの設定ガイド' })).toBeTruthy()
  })
})

describe('はじめの設定を閉じている人', () => {
  it('札だけの画面では業種の設定を読まず、ダッシュボードでは読む', async () => {
    net.gettingStarted.mockImplementation(async (accountId: string) => stepsPayload(accounts[accountId] ?? 2, true))
    let releaseStyle!: () => void
    net.styleGet.mockImplementation(() => new Promise(resolve => {
      releaseStyle = () => resolve({ success: true, data: { style: 'ec', styleSelected: true, version: 1 } })
    }))
    switchTo('acc-3')
    nav.path = '/friends'
    render(<Shell />)
    await waitFor(() => expect(net.gettingStarted).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    /* 閉じていると分かってから業種が分かっても、札だけの画面では業種の設定を読まない。 */
    await act(async () => { releaseStyle(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(net.googleConnection).not.toHaveBeenCalled()
    expect(screen.queryByRole('link', { name: /はじめの設定/ })).toBeNull()

    net.styleGet.mockResolvedValue({ success: true, data: { style: 'ec', styleSelected: true, version: 1 } })
    reopen('/')
    await waitFor(() => expect(net.googleConnection).toHaveBeenCalledTimes(1))
  })

  it('最初から閉じていると分かっている時は、札だけの画面で業種の設定を一度も読まない', async () => {
    net.gettingStarted.mockImplementation(async (accountId: string) => stepsPayload(accounts[accountId], true))
    net.styleGet.mockResolvedValue({ success: true, data: { style: 'ec', styleSelected: true, version: 1 } })
    nav.path = '/getting-started'
    render(<Shell />)
    await waitFor(() => expect(net.googleConnection).toHaveBeenCalledTimes(1))
    net.googleConnection.mockClear()
    reopen('/friends')
    reopen('/tags')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(net.googleConnection).not.toHaveBeenCalled()
  })
})

describe('読まない人・画面', () => {
  function SharedSetupProbe() {
    const shared = useSharedGuide()
    return <p>{shared?.setup ? '進み具合を貸す' : '進み具合を貸さない'}</p>
  }

  it('閲覧のみの人にははじめの設定も業種の設定も読まず、画面側へ進み具合を貸さない', async () => {
    nav.role = 'viewer'
    render(<GuideHost><SetupChip /><SharedSetupProbe /></GuideHost>)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(net.gettingStarted).not.toHaveBeenCalled()
    expect(net.googleConnection).not.toHaveBeenCalled()
    expect(net.styleGet).not.toHaveBeenCalled()
    expect(screen.getByText('進み具合を貸さない')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /はじめの設定/ })).toBeNull()
  })

  it.each(['/login', '/health'])('%s では読まない', async (path) => {
    nav.path = path
    render(<Shell />)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(net.gettingStarted).not.toHaveBeenCalled()
  })

  it('統括の画面では、選んでいる店の進み具合を読めていても札を出さず、店の画面へ戻るとまた出す', async () => {
    function SummaryProbe() {
      const shared = useSharedGuide()
      return <p>{shared?.summary ? `進み具合 ${shared.summary.done}/${shared.summary.total}` : '進み具合なし'}</p>
    }
    nav.path = '/hq'
    const view = render(<GuideHost><SetupChip /><SummaryProbe /></GuideHost>)
    expect(await screen.findByText('進み具合 0/4')).toBeTruthy()
    expect(screen.queryByText(/はじめの設定/)).toBeNull()
    expect(screen.queryByRole('link', { name: /はじめの設定/ })).toBeNull()
    nav.path = '/tags'
    view.rerender(<GuideHost><SetupChip /><SummaryProbe /></GuideHost>)
    expect(await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })).toBeTruthy()
  })
})

describe('案内中かどうかは最初の描画から分かる', () => {
  it('案内中に札だけの画面を開いた時は、控えの古い数を一度も出さずに読み直す', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    accounts['acc-1'] = 3
    writeGuideEngineState('acc-1', { phase: 'active', stepKey: 'friendAdd', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'active', stepKey: 'friendAdd', procedureIndex: 1 } })
    reopen('/friends')
    expect(screen.queryByText('はじめの設定 0/4')).toBeNull()
    expect(await screen.findByText('はじめの設定 1/4')).toBeTruthy()
    expect(net.gettingStarted).toHaveBeenCalledTimes(2)
  })
})

describe('保存した後の札', () => {
  const refreshing = () => screen.queryByRole('status', { name: 'はじめの設定の進み具合を確認しています' })
  const failed = () => screen.queryByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。もう一度読み込む' })

  it('保存した直後は前の数を出さずに確認中にし、読み直しが終わったら新しい数を出す', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    let resolveRefresh!: (value: unknown) => void
    net.gettingStarted.mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve }))

    act(() => { window.dispatchEvent(new CustomEvent(API_MUTATION_SUCCEEDED, { detail: { accountId: 'acc-1' } })) })
    /* 保存した直後（読み直しを待つ間も、通信中も）は前の数を出さない。 */
    expect(refreshing()).toBeTruthy()
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()
    await waitFor(() => expect(net.gettingStarted).toHaveBeenCalledTimes(2))
    expect(refreshing()).toBeTruthy()
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()

    /* 読み直しが終わったら新しい数。 */
    await act(async () => { resolveRefresh(stepsPayload(3)) })
    expect(await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })).toBeTruthy()
    expect(refreshing()).toBeNull()
    expect(failed()).toBeNull()
  })

  it('読み直しに失敗したら前の数ではなく失敗の形にし、押すともう一度読み込んで新しい数にする', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    net.gettingStarted.mockRejectedValueOnce(new Error('通信エラー'))

    act(() => { window.dispatchEvent(new CustomEvent(API_MUTATION_SUCCEEDED, { detail: { accountId: 'acc-1' } })) })
    await waitFor(() => expect(failed()).toBeTruthy())
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()
    expect(refreshing()).toBeNull()

    accounts['acc-1'] = 3
    fireEvent.click(failed()!)
    expect(refreshing()).toBeTruthy()
    expect(await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })).toBeTruthy()
    expect(failed()).toBeNull()
  })
})

describe('保存した後の札（業種の設定・一時停止・店の切り替え）', () => {
  const refreshing = () => screen.queryByText('はじめの設定 確認中…')
  const failedRetry = () => screen.queryByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。もう一度読み込む' })
  const save = (accountId = 'acc-1') => act(() => { window.dispatchEvent(new CustomEvent(API_MUTATION_SUCCEEDED, { detail: { accountId } })) })

  it('保存の後の読み直しで業種の設定（Google）の取得だけが失敗したら、未確認を含む数ではなく失敗の札にする', async () => {
    net.styleGet.mockResolvedValue({ success: true, data: { style: 'ec', styleSelected: true, version: 1 } })
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/5。はじめの設定を開く' })
    net.googleConnection.mockRejectedValueOnce(new Error('通信エラー'))
    save()
    const ecFailedRetry = () => screen.queryByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。もう一度読み込む' })
    await waitFor(() => expect(ecFailedRetry()).toBeTruthy())
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()

    fireEvent.click(ecFailedRetry()!)
    expect(await screen.findByRole('link', { name: 'はじめの設定 0/5。はじめの設定を開く' })).toBeTruthy()
    expect(ecFailedRetry()).toBeNull()
  })

  it('開いた時に業種の設定（Google）の取得が失敗した時は、今までどおり未確認を含む数を出す', async () => {
    net.styleGet.mockResolvedValue({ success: true, data: { style: 'ec', styleSelected: true, version: 1 } })
    net.googleConnection.mockRejectedValueOnce(new Error('通信エラー'))
    render(<Shell />)
    expect(await screen.findByRole('link', { name: 'はじめの設定 0/5。はじめの設定を開く' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。もう一度読み込む' })).toBeNull()
  })

  it('一時停止中に保存しても、確認中の間に札から再開できる', async () => {
    nav.path = '/getting-started'
    writeGuideEngineState('acc-1', { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 } })
    render(<Shell />)
    await screen.findByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })
    net.gettingStarted.mockImplementationOnce(() => new Promise(() => {}))
    save()
    const resume = screen.getByRole('button', { name: 'はじめの設定の進み具合を確認しています。ガイドを再開する' })
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()
    fireEvent.click(resume)
    await waitFor(() => expect(net.guideSave).toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active', stepKey: 'attributes' })))
  })

  it('一時停止中に読み直しが失敗しても、札から読み直して再開できる', async () => {
    nav.path = '/getting-started'
    writeGuideEngineState('acc-1', { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 } })
    render(<Shell />)
    await screen.findByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })
    net.gettingStarted.mockRejectedValueOnce(new Error('通信エラー'))
    save()
    const resume = await screen.findByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。読み直してガイドを再開する' })
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()
    const calls = net.gettingStarted.mock.calls.length
    fireEvent.click(resume)
    await waitFor(() => expect(net.guideSave).toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active', stepKey: 'attributes' })))
    await waitFor(() => expect(net.gettingStarted.mock.calls.length).toBeGreaterThan(calls))
  })

  it.each(['確認中', '失敗'] as const)('保存の後の%sの間に店を切り替えたら、前の店の確認中・失敗も数も出さず、その店の数を出す', async (phase) => {
    const view = render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    if (phase === '確認中') net.gettingStarted.mockImplementationOnce(() => new Promise(() => {}))
    else net.gettingStarted.mockRejectedValueOnce(new Error('通信エラー'))
    save()
    if (phase === '確認中') await waitFor(() => expect(net.gettingStarted).toHaveBeenCalledTimes(2))
    else await waitFor(() => expect(failedRetry()).toBeTruthy())

    switchTo('acc-2')
    view.rerender(<Shell />)
    expect(refreshing()).toBeNull()
    expect(failedRetry()).toBeNull()
    expect(screen.queryByText('はじめの設定 0/4')).toBeNull()
    expect(await screen.findByRole('link', { name: 'はじめの設定 2/4。はじめの設定を開く' })).toBeTruthy()
    expect(refreshing()).toBeNull()
    expect(failedRetry()).toBeNull()
  })
})

describe('失敗の札から再開する時は、読み直しの成功を待つ', () => {
  async function pausedAndFailed() {
    nav.path = '/getting-started'
    writeGuideEngineState('acc-1', { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 } })
    render(<Shell />)
    await screen.findByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })
    net.gettingStarted.mockRejectedValueOnce(new Error('通信エラー'))
    act(() => { window.dispatchEvent(new CustomEvent(API_MUTATION_SUCCEEDED, { detail: { accountId: 'acc-1' } })) })
    return screen.findByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。読み直してガイドを再開する' })
  }

  it('読み直しが遅れて成功したら、その時に再開する（成功の前には再開しない）', async () => {
    const chip = await pausedAndFailed()
    let resolveRetry!: (value: unknown) => void
    net.gettingStarted.mockImplementationOnce(() => new Promise(resolve => { resolveRetry = resolve }))
    fireEvent.click(chip)
    await waitFor(() => expect(screen.queryByText('はじめの設定 確認中…')).toBeTruthy())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(net.guideSave).not.toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active' }))

    await act(async () => { resolveRetry(stepsPayload(2)) })
    await waitFor(() => expect(net.guideSave).toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active', stepKey: 'attributes' })))
  })

  it('読み直しを待っている間にもう一度押しても、再開も読み直しも重ねず、成功を待って1回だけ再開する', async () => {
    const chip = await pausedAndFailed()
    let resolveRetry!: (value: unknown) => void
    net.gettingStarted.mockImplementationOnce(() => new Promise(resolve => { resolveRetry = resolve }))
    fireEvent.click(chip)
    const checking = await screen.findByRole('button', { name: 'はじめの設定の進み具合を確認しています。ガイドを再開する' })
    const reads = net.gettingStarted.mock.calls.length
    fireEvent.click(checking)
    fireEvent.click(checking)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(net.guideSave).not.toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active' }))
    expect(net.gettingStarted.mock.calls.length).toBe(reads)

    await act(async () => { resolveRetry(stepsPayload(2)) })
    await waitFor(() => expect(net.guideSave).toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active', stepKey: 'attributes' })))
    expect(net.guideSave.mock.calls.filter(([, input]) => (input as { phase?: string }).phase === 'active')).toHaveLength(1)
  })

  it('読み直しがもう一度失敗したら再開せず、「読み込めません」のまま残す', async () => {
    const chip = await pausedAndFailed()
    net.gettingStarted.mockRejectedValueOnce(new Error('通信エラー'))
    fireEvent.click(chip)
    await waitFor(() => expect(net.gettingStarted).toHaveBeenCalledTimes(3))
    expect(await screen.findByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。読み直してガイドを再開する' })).toBeTruthy()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(net.guideSave).not.toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active' }))
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()
  })
})

describe('進み具合に関わる保存の時だけ札を変える', () => {
  const refreshing = () => screen.queryByText('はじめの設定 確認中…')
  const saveAt = (path: string) => act(() => { announceApiMutation(path, 'acc-1') })

  it.each([
    '/api/tags', '/api/friend-add-rules/rule-1', '/api/scenarios/scn-1/test', '/api/rich-menu-groups/group-1',
    '/api/restaurant-test/tables?storeId=s', '/api/restaurant-test/opening-hours', '/api/restaurant-test/menus/m-1',
    '/api/restaurant-test/google/connection', '/api/dashboard/style', '/api/getting-started/first-message/send',
    '/api/line-accounts/acc-1', '/api/line-accounts/acc-1/connection-checks', '/api/dashboard/style/members/friend-1',
  ])('%s の保存のあとは前の数を出さずに確認中にし、読み直しが終わると新しい数を出す', async (path) => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    accounts['acc-1'] = 3
    saveAt(path)
    expect(refreshing()).toBeTruthy()
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()
    expect(await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })).toBeTruthy()
  })

  it.each([
    '/api/chats/friend-1/messages', '/api/chats/read-all', '/api/broadcasts', '/api/restaurant-test/reservations/r-1', '/api/booking/admin/bookings/b-1',
    '/api/dashboard/style/restaurant-reservations/r-1', '/api/dashboard/style/event-bookings/eb-1', '/api/dashboard/style/bookings/b-1',
    '/api/line-accounts/acc-1/folder', '/api/line-accounts/order', '/api/line-accounts/hierarchy', '/api/line-accounts/acc-1/tags',
  ])('%s の保存（進み具合が見ていない）では札も控えも変えず、読み直さない', async (path) => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    const stored = Object.keys(window.sessionStorage).filter(key => key.includes('acc-1'))
    expect(stored.length).toBeGreaterThan(0)
    saveAt(path)
    expect(refreshing()).toBeNull()
    expect(screen.getByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })).toBeTruthy()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
    expect(net.gettingStarted).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })).toBeTruthy()
    expect(Object.keys(window.sessionStorage).filter(key => key.includes('acc-1'))).toEqual(stored)
  })

  it('関わる保存のあとに読み直しが失敗したら、前の数ではなく「読み込めません」にする', async () => {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    net.gettingStarted.mockRejectedValueOnce(new Error('通信エラー'))
    saveAt('/api/tags')
    expect(await screen.findByRole('button', { name: 'はじめの設定の進み具合を読み込めませんでした。もう一度読み込む' })).toBeTruthy()
    expect(screen.queryByText(/はじめの設定 \d+\/\d+/)).toBeNull()
  })

  it('一時停止中に関わる保存をしても、確認中の札から再開できる', async () => {
    nav.path = '/getting-started'
    writeGuideEngineState('acc-1', { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 } })
    render(<Shell />)
    await screen.findByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })
    net.gettingStarted.mockImplementationOnce(() => new Promise(() => {}))
    saveAt('/api/tags')
    fireEvent.click(screen.getByRole('button', { name: 'はじめの設定の進み具合を確認しています。ガイドを再開する' }))
    await waitFor(() => expect(net.guideSave).toHaveBeenCalledWith('acc-1', expect.objectContaining({ phase: 'active', stepKey: 'attributes' })))
  })

  it('一時停止中に関係の無い保存をしても、再開のボタンと数はそのまま', async () => {
    nav.path = '/getting-started'
    writeGuideEngineState('acc-1', { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 }, 'staff-1')
    net.guideGet.mockResolvedValue({ success: true, data: { phase: 'paused', stepKey: 'attributes', procedureIndex: 1 } })
    render(<Shell />)
    await screen.findByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })
    saveAt('/api/chats/friend-1/messages')
    expect(screen.getByRole('button', { name: 'はじめの設定 0/4。ガイドを再開する' })).toBeTruthy()
  })
})

describe('画面を直接開いた時の前回の数', () => {
  const previous = () => document.querySelector('[data-setup-chip="previous"]')
  /** 一度読み終えてから、タブを開き直す（タブの控えは消え、端末の控えだけが残る）。次の答えは返らない。 */
  async function openedBefore() {
    render(<Shell />)
    await screen.findByRole('link', { name: 'はじめの設定 0/4。はじめの設定を開く' })
    cleanup(); window.sessionStorage.clear()
    net.gettingStarted.mockImplementation(() => new Promise(() => {}))
  }

  it('最初の答えを待つ間は同じ店の前回の数を出し、答えが届いたら新しい数にする', async () => {
    await openedBefore()
    let answer!: (value: unknown) => void
    net.gettingStarted.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    render(<Shell />)
    expect(previous()?.textContent).toBe('はじめの設定 0/4')
    expect(previous()?.getAttribute('aria-label')).toContain('前回の数です')
    await waitFor(() => expect(answer).toBeTruthy())
    await act(async () => { answer(stepsPayload(3)) })
    await screen.findByRole('link', { name: 'はじめの設定 1/4。はじめの設定を開く' })
    expect(previous()).toBeNull()
  })

  it('前回の数は今の並びと同じ数え方で残し、LINEがつながっていない間だけその段も数える', async () => {
    const stored = () => Object.keys(window.localStorage).filter(key => key.includes('setup-chip:acc-1'))
      .map(key => JSON.stringify(JSON.parse(window.localStorage.getItem(key)!)))
    const unconnected = stepsPayload(2)
    unconnected.data.steps[0].state = 'todo'
    for (const [payload, count] of [[unconnected, '0/5'], [stepsPayload(3), '1/4']] as const) {
      window.localStorage.clear(); window.sessionStorage.clear(); clearCommonCaches()
      net.gettingStarted.mockImplementation(async () => payload)
      render(<Shell />)
      await screen.findByRole('link', { name: `はじめの設定 ${count}。はじめの設定を開く` })
      const [finished, total] = count.split('/')
      expect(stored()).toHaveLength(1)
      expect(stored()[0]).toContain(`"done":${finished},"total":${total},`)
      cleanup(); window.sessionStorage.clear()
      net.gettingStarted.mockImplementation(() => new Promise(() => {}))
      render(<Shell />)
      expect(previous()?.textContent).toBe(`はじめの設定 ${count}`)
      cleanup()
    }
  })

  it('別の店・権限が変わった人・閲覧のみ・共通の控えを捨てた後は出さない', async () => {
    await openedBefore()
    switchTo('acc-2')
    const other = render(<Shell />)
    expect(previous()).toBeNull()
    other.unmount()
    switchTo('acc-1')
    for (const role of ['admin', 'viewer']) {
      nav.role = role
      const changed = render(<Shell />)
      expect(previous()).toBeNull()
      changed.unmount()
    }
    nav.role = 'owner'
    clearCommonCaches()
    render(<Shell />)
    expect(previous()).toBeNull()
  })

  it('関係する保存をしたら前回の数を捨て、開き直しても出さない', async () => {
    await openedBefore()
    const view = render(<Shell />)
    expect(previous()).toBeTruthy()
    act(() => { announceApiMutation('/api/tags', 'acc-1') })
    expect(previous()).toBeNull()
    view.unmount()
    render(<Shell />)
    expect(previous()).toBeNull()
  })

  it('読み込みに失敗した時は前回の数を残さない', async () => {
    await openedBefore()
    net.gettingStarted.mockRejectedValue(new Error('offline'))
    render(<Shell />)
    await waitFor(() => expect(previous()).toBeNull())
  })
})
