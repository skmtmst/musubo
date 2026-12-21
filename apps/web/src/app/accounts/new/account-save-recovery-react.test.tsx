// @vitest-environment happy-dom
import { confirmConnectionInput } from '@/test-utils/line-connection-input'
import { precheckChoice } from '@/test-utils/precheck-choice'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import NewLineAccountPage from './page'
import { ApiError } from '@/lib/api'
import { deferred } from '@/test-utils/race'

/**
 * R523: LINEアカウント登録の保存応答を失うと未保存と誤案内し、再試行で重複する。
 * - 本人の途中登録がサーバーで確認できれば、保存済みのIDで接続確認から再開する。
 * - 応答のない保存失敗は「DBには保存していません」と断定せず、同じチャネルIDの
 *   登録済みを照合して詳細への復帰を出す。
 * - 重複エラー（同じ情報での再試行）は行き止まりにせず、登録済みの詳細へ案内する。
 * - 行が無い真の失敗は従来どおり失敗として出す。
 */
const calls = vi.hoisted(() => ({
  connectCheck: vi.fn(), connect: vi.fn(), stepFollowerImport: vi.fn(), list: vi.fn(),
  registrationResume: vi.fn(), registrationReceipt: vi.fn(), get: vi.fn(), styleGet: vi.fn(),
}))
const notices = vi.hoisted(() => ({ lineRegistration: vi.fn() }))
vi.mock('@/lib/staff-role', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, api: { lineAccounts: calls, hqNotices: notices, friends: { list: async () => ({success:true,data:{total:0}}) }, lineAccountTags: { list: async () => ({success:true,data:[]}) }, staff: { list: async () => ({success:true,data:[]}) } } }
})
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,QR' } }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), usePathname: () => '/accounts/new', useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: calls.styleGet } }))

const passedSteps = [
  'チャネルIDとシークレットでアクセストークンを発行',
  '公式アカウントの名前とアイコンを取得',
  'Webhook URLを登録して、実際に届くかテスト',
  'LINE Loginチャネルを確認して、LIFFアプリを作成',
  '認証済みアカウントかを判定',
].map((message, index) => ({ order: index + 1, state: 'passed', message }))

const checked = {
  success: true,
  data: {
    steps: passedSteps,
    displayName: 'LINE公式名',
    pictureUrl: null,
    basicId: '@line',
    liffId: '2007123456-auto',
    followerImport: { capability: 'unavailable', phase: 'not_started' },
    remainingActions: [],
  },
}

afterEach(() => { cleanup(); window.localStorage?.clear(); delete document.documentElement.dataset.theme })
beforeEach(() => {
  vi.clearAllMocks(); document.documentElement.dataset.theme='v8'
  calls.connectCheck.mockResolvedValue(checked)
  calls.connect.mockResolvedValue({ success: true, data: { ...checked.data, id: 'new-account' } })
  calls.list.mockResolvedValue({ success: true, data: [] })
  calls.registrationResume.mockReset().mockRejectedValue(new ApiError(404, 'LINE_ACCOUNT_NOT_FOUND'))
  calls.registrationReceipt.mockReset().mockResolvedValue({ success: true, data: { status: 'waiting', receivedAt: null } })
  calls.get.mockResolvedValue({ success: true, data: { id: 'acc-resume', name: '登録途中のアカウント', basicId: '@fixture' } })
  calls.styleGet.mockResolvedValue({ success: true, data: { style: 'standard', styleSelected: false, version: 0 } })
  notices.lineRegistration.mockResolvedValue({ success: true, data: { available: false } })
})

const fill = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } })
const next = () => fireEvent.click(screen.getByRole('button', { name: 'LINE接続へ進む' }))
/** ②の中だけ進むボタンの名前が違う（v07 Fqy29）。 */
const nextStep = confirmConnectionInput
const ack = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }))
const pick = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))

/**
 * ①事前確認（v07 p6zMkA）を抜ける。Q1=ある／Q2=引き継がない／Q4=使っていない を選ぶと
 * Q3・Q5は尋ねないので、3問＋チェック結果の「次へ」で②-1 Messaging API に入る。
 */
function clearPrecheck() {
  fireEvent.click(precheckChoice('q1', 'はい'))
  fireEvent.click(precheckChoice('q2', 'いいえ'))
  fireEvent.click(precheckChoice('q4', 'いいえ'))
  next()
}

/**
 * v07（Fqy29）の順番どおり：①→②-1 Messaging API→②-2 Webhook→②-3 LINEログイン→③Step1。
 * 5行の確認が全部通ると「登録する」が出る（5行 × 420ms）。
 */
function enterCheckStep() {
  render(<NewLineAccountPage />)
  clearPrecheck()
  fill('v8-channel-id', '123456789')
  fill('v8-channel-secret', 'synthetic-secret')
  nextStep()
  fill('v8-provider-id', '2005648758')
  nextStep()
  ack('URLを貼り付けて「更新」を押した')
  ack('「Webhookの利用」をONにした')
  ack('「Webhookの再送」をONにした')
  ack('「エラーの統計情報」をONにした')
  nextStep()
  fill('v8-login-channel-id', '2007123456')
  fill('v8-login-channel-secret', 'synthetic-login-secret')
  ack('このLINE公式アカウントをリンクした')
  ack('チャネルを「公開済み」にした')
  nextStep()
}

async function enterSaveStep() {
  enterCheckStep()
  fireEvent.click(screen.getByRole('button', { name: '接続を確かめる' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'このアカウントを登録する' })).toBeTruthy(), { timeout: 5000 })
}

async function save() {
  fireEvent.click(screen.getByRole('button', { name: 'このアカウントを登録する' }))
}

describe('R523 保存の応答消失と重複（本物のReact）', () => {
  it('保存応答を失っても本人の途中登録のIDを受け取り、LINEの受信確認後に使い方へ進む', async () => {
    await enterSaveStep()
    calls.connect.mockRejectedValue(new Error('fetch failed'))
    calls.registrationResume.mockResolvedValueOnce({ success: true, data: { accountId: 'acc-resume' } })
    const waiting = deferred<{ success: true; data: { status: 'waiting'; receivedAt: null } }>()
    calls.registrationReceipt.mockReturnValueOnce(waiting.promise).mockResolvedValueOnce({
      success: true, data: { status: 'confirmed', receivedAt: '2026-10-20T10:00:02+09:00' },
    })
    calls.list.mockClear()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => { await save() })
      expect(screen.getByLabelText('登録の状態を確認しています')).toBeTruthy()
      expect(calls.registrationResume).toHaveBeenCalledExactlyOnceWith('123456789')
      expect(calls.registrationReceipt).toHaveBeenCalledExactlyOnceWith('acc-resume')
      expect(calls.list).not.toHaveBeenCalled()
      expect(calls.get).not.toHaveBeenCalled()

      await act(async () => waiting.resolve({ success: true, data: { status: 'waiting', receivedAt: null } }))
      expect(screen.getByRole('heading', { name: 'スマホで友だち追加してください' })).toBeTruthy()
      expect(screen.getByText('受信を待っています')).toBeTruthy()
      expect(screen.queryByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeNull()
      expect(calls.get).toHaveBeenCalledExactlyOnceWith('acc-resume')

      await act(async () => vi.advanceTimersByTimeAsync(5000))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '使い方へ進む' })) })
      expect(screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeTruthy()
      expect(calls.registrationReceipt.mock.calls).toEqual([['acc-resume'], ['acc-resume']])
      expect(calls.styleGet).toHaveBeenCalledExactlyOnceWith('acc-resume', true)
      expect(calls.connect).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('応答を失っても未保存と断定せず、登録済みの詳細へ復帰する', async () => {
    await enterSaveStep()
    // サーバ側では行が作られたが、応答だけ届かない。
    calls.connect.mockRejectedValue(new Error('fetch failed'))
    calls.list.mockResolvedValue({
      success: true,
      data: [{ id: 'acc-9', channelId: '123456789', name: '登録済み' }],
    })
    await save()

    await screen.findByText('保存は終わっている可能性があります。登録済みのアカウントを開いて確認してください。')
    expect(screen.queryByText(/DBには保存していません/)).toBeNull()
    const back = screen.getByRole('link', { name: '登録済みのアカウントを開く' })
    expect(back.getAttribute('href')).toBe('/accounts/detail?id=acc-9')
    expect(calls.registrationResume).toHaveBeenCalledExactlyOnceWith('123456789')
    expect(calls.registrationReceipt).not.toHaveBeenCalled()
    // 重複作成はしない（保存口は1回だけ）。
    expect(calls.connect).toHaveBeenCalledTimes(1)
  })

  it('同じ情報での再試行の重複エラーは行き止まりにせず詳細へ案内する', async () => {
    await enterSaveStep()
    calls.connect.mockResolvedValue({ success: false, error: 'channelId already registered' })
    calls.list.mockResolvedValue({
      success: true,
      data: [{ id: 'acc-9', channelId: '123456789', name: '登録済み' }],
    })
    await save()

    await screen.findByText('このチャネルIDは登録済みです。登録済みのアカウントを開いて確認してください。')
    expect(screen.getByRole('link', { name: '登録済みのアカウントを開く' }).getAttribute('href')).toBe('/accounts/detail?id=acc-9')
    expect(calls.registrationResume).toHaveBeenCalledExactlyOnceWith('123456789')
    expect(calls.registrationReceipt).not.toHaveBeenCalled()
  })

  it('行が無い真の失敗は失敗として出す', async () => {
    await enterSaveStep()
    calls.connect.mockRejectedValue(new Error('fetch failed'))
    calls.list.mockResolvedValue({ success: true, data: [] })
    await save()

    await screen.findByText('登録できませんでした。時間をおいて、もう一度お試しください。')
    expect(screen.queryByText(/DBには保存していません/)).toBeNull()
    expect(calls.registrationResume).toHaveBeenCalledExactlyOnceWith('123456789')
    expect(calls.registrationReceipt).not.toHaveBeenCalled()
  })
})


describe('接続確認の失敗後も入力と権限の案内を保つ', () => {
  it.each([
    [403, 'この操作の権限がありません。権限や対象範囲を確認してください。'],
    [429, '混み合っています。60秒ほど待ってから、もう一度お試しください。'],
  ])('%iでは原因を案内し、登録せず入力を残す', async (status, message) => {
    enterCheckStep()
    calls.connectCheck.mockRejectedValue(new ApiError(status, undefined, undefined, undefined, undefined, 60))
    fireEvent.click(screen.getByRole('button', { name: '接続を確かめる' }))
    await screen.findByText(message)
    expect(calls.connectCheck).toHaveBeenCalledOnce()
    expect(calls.connect).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'このアカウントを登録する' })).toBeNull()
    expect(screen.getByRole('button', { name: 'もう一度確かめる' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '戻る' }))
    expect((document.getElementById('v8-login-channel-id') as HTMLInputElement).value).toBe('2007123456')
    expect((document.getElementById('v8-login-channel-secret') as HTMLInputElement).value).toBe('synthetic-login-secret')
    fireEvent.click(screen.getByRole('button', { name: 'Webhookの設定を変更する' }))
    fireEvent.click(screen.getByRole('button', { name: 'プロバイダーIDを変更する' }))
    fireEvent.click(screen.getByRole('button', { name: 'Messaging APIを変更する' }))
    expect((document.getElementById('v8-channel-id') as HTMLInputElement).value).toBe('123456789')
    expect((document.getElementById('v8-channel-secret') as HTMLInputElement).value).toBe('synthetic-secret')
  })

  it('403 以外の通信失敗では、結果を確認できなかった案内と最新一覧の確認を保つ', async () => {
    enterCheckStep()
    calls.connectCheck.mockRejectedValue(new TypeError('Failed to fetch'))
    fireEvent.click(screen.getByRole('button', { name: '接続を確かめる' }))
    await screen.findByText('通信に失敗したため接続の確認結果を確認できませんでした。最新の一覧を確かめてから、もう一度お試しください。')
    expect(calls.connectCheck).toHaveBeenCalledOnce()
    expect(calls.connect).not.toHaveBeenCalled()
  })
})
