// @vitest-environment happy-dom
import { confirmConnectionInput } from '@/test-utils/line-connection-input'
import { precheckChoice } from '@/test-utils/precheck-choice'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { deferred } from '@/test-utils/race'
import NewLineAccountPage from './page'

/*
 * v07（LINE新規追加_v07.pen・2026-10-18承認）の5段の通し。
 * ②は4つ、③は2つの小さな段に分かれ、登録は③Step1の「登録する」で行う。
 * 登録前のタグ・親アカウント・担当範囲・既存LIFF IDの入力は承認済みの設計で外したので、
 * ここでは確かめない（wire の tagIds などは空のまま送る）。
 */

const calls = vi.hoisted(() => ({
  connectCheck: vi.fn(), connect: vi.fn(), followerImportState: vi.fn(), stepFollowerImport: vi.fn(), list: vi.fn(), followerInsight: vi.fn(), registrationReceipt: vi.fn(),
}))
const friends = vi.hoisted(() => ({ list: vi.fn() }))
// 登録完了直後の契約者専用LINEの登録案内（★管理画面 37-7）。既定は「運営側で未設定」なので何も出ない
const accountTags = vi.hoisted(() => ({ list: vi.fn(async () => ({success:true,data:[{id:'tag-own',name:'店舗',color:null}]})) }))
const notices = vi.hoisted(() => ({ lineRegistration: vi.fn(), lineRegistrationStatus: vi.fn() }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: vi.fn(async () => ({ success: true, data: { style: 'standard', styleSelected: false, version: 0 } })), save: vi.fn(async () => ({ success: true, data: { version: 1 } })) } }))
vi.mock('@/lib/staff-role', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', () => ({ api: { lineAccounts: calls, lineAccountTags: accountTags, hqNotices: notices, friends, staff: { list: async () => ({ success: true, data: [] }) } } }))
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,QR' } }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), usePathname: () => '/accounts/new', useRouter: () => ({ push: vi.fn() }) }))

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
const confirmedReceipt = { success: true, data: { status: 'confirmed', receivedAt: '2026-10-20T10:00:02.000+09:00' } }

afterEach(() => { cleanup(); window.localStorage?.clear(); delete document.documentElement.dataset.theme })
beforeEach(() => {
  sessionStorage.clear()
  vi.clearAllMocks(); document.documentElement.dataset.theme='v8'
  calls.list.mockResolvedValue({success:true,data:[]}); calls.followerInsight.mockResolvedValue({success:true,data:{total:null}});
  calls.connectCheck.mockResolvedValue(checked)
  calls.connect.mockResolvedValue({ success: true, data: { ...checked.data, id: 'new-account' } })
  calls.registrationReceipt.mockResolvedValue(confirmedReceipt)
  friends.list.mockResolvedValue({ success: true, data: { total: 0 } })
  notices.lineRegistrationStatus.mockResolvedValue({ success: true, data: { linked: false } })
  notices.lineRegistration.mockResolvedValue({ success: true, data: { available: false } })
})

const fill = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } })
const next = () => fireEvent.click(screen.getByRole('button', { name: 'LINE接続へ進む' }))
/** ②の中だけ進むボタンの名前が違う（v07 Fqy29）。 */
const nextStep = confirmConnectionInput
const ack = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }))

/**
 * ①事前確認を最短で通す。回答時に次の質問へ進み、チェック結果で「次へ」を押す。
 * Q1=はい → Q2=いいえ（Q3は尋ねない）→ Q4=使っていません（Q5は尋ねない）→ チェック結果 → ②へ。
 */
function passPrecheck() {
  fireEvent.click(precheckChoice('q1', 'はい'))
  fireEvent.click(precheckChoice('q2', 'いいえ'))
  fireEvent.click(precheckChoice('q4', 'いいえ'))
  expect(screen.getByText('つなぐ前に知っておくこと')).toBeTruthy()
  next()
}

/**
 * ①→②-1 Messaging API→②-2 プロバイダーID→②-3 Webhook→②-4 LINEログイン→③Step1。
 * 入力を変えると確認がやり直しになるので、先に全部入れる。
 */
function enterCheckStep() {
  render(<NewLineAccountPage />)
  passPrecheck()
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
  expect(screen.getByRole('button', { name: '接続を確かめる' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'LINEログインのチャネルIDとチャネルシークレット', exact: true }))
}

/** 5行は1行ずつ順に出るので、すべて通るまで待つ（5行 × 420ms）。 */
async function runCheck() {
  fireEvent.click(screen.getByRole('button', { name: '接続を確かめる' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'このアカウントを登録する' })).toBeTruthy(), { timeout: 5000 })
}

/** ③Step1で登録し、③Step2・④を通って⑤まで進む。 */
async function saveAndFinish() {
  const confirmation = deferred<typeof confirmedReceipt>()
  calls.registrationReceipt.mockReturnValueOnce(confirmation.promise)
  fireEvent.click(screen.getByRole('button', { name: 'このアカウントを登録する' }))
  const heading = await screen.findByRole('heading', { name: 'スマホで友だち追加してください' })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  await act(async () => confirmation.resolve(confirmedReceipt))
  fireEvent.click(await screen.findByRole('button', { name: '使い方へ進む' }))
  const dialog = await screen.findByRole('dialog', { name: '使い方のスタイルを選ぶ' })
  expect(within(dialog).getByRole('heading', { name: '使い方のスタイルを選ぶ' })).toBeTruthy()
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
  fireEvent.click(within(dialog).getByRole('button', { name: 'このスタイルにする' }))
  const next = within(dialog).getByRole('button', { name: '次へ' }) as HTMLButtonElement
  await waitFor(() => expect(next.disabled).toBe(false))
  fireEvent.click(next)
}

describe('LINEアカウント作成ウィザード', () => {
  it('質問・段・小さな段を進めたら現在の題へ焦点を移し、本文全体には当てない', () => {
    render(<NewLineAccountPage />)
    const expectHeadingFocus = () => {
      const heading = document.activeElement as HTMLElement
      expect(['H2', 'H3']).toContain(heading.tagName)
      expect(heading.getAttribute('tabindex')).toBe('-1')
      expect(heading.hasAttribute('data-step-heading')).toBe(true)
      expect(heading.closest('[data-step-content]')).not.toBeNull()
      expect(document.querySelectorAll('[data-step-content][tabindex]')).toHaveLength(0)
      return heading
    }
    const firstText = expectHeadingFocus().textContent
    fireEvent.click(precheckChoice('q1', 'はい'))
    const second = expectHeadingFocus()
    expect(second.textContent).not.toBe(firstText)
    expect(second).toBe(screen.getByRole('heading', { name: second.textContent! }))
    fireEvent.click(precheckChoice('q2', 'いいえ'))
    expectHeadingFocus()
    fireEvent.click(precheckChoice('q4', 'いいえ'))
    expect(expectHeadingFocus()).toBe(screen.getByRole('heading', { name: 'つなぐ前に知っておくこと' }))
    next()
    expect(expectHeadingFocus()).toBe(screen.getByRole('heading', { name: 'Messaging APIのチャネルIDとチャネルシークレット' }))
    fill('v8-channel-id', '123456789')
    fill('v8-channel-secret', 'synthetic-secret')
    nextStep()
    expect(expectHeadingFocus()).toBe(screen.getByRole('heading', { name: 'プロバイダーID' }))
    fireEvent.click(screen.getByRole('button', { name: 'Messaging APIを変更する', exact: true }))
    expect(expectHeadingFocus()).toBe(screen.getByRole('heading', { name: 'Messaging APIのチャネルIDとチャネルシークレット' }))
    expect((document.getElementById('v8-channel-id') as HTMLInputElement).value).toBe('123456789')
  })

  it('済んだカードを開き直しても入力を保つ', () => {
    render(<NewLineAccountPage />)
    passPrecheck()
    fill('v8-channel-id', '123456789')
    fill('v8-channel-secret', 'synthetic-secret')
    nextStep()
    expect(screen.queryByRole('button', { name: 'Webhookの設定を変更する' })).toBeNull()
    const back = screen.getByRole('button', { name: 'Messaging APIを変更する' })
    back.focus()
    expect(document.activeElement).toBe(back)
    fireEvent.click(back)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Messaging APIのチャネルIDとチャネルシークレット' }))
    expect((document.getElementById('v8-channel-id') as HTMLInputElement).value).toBe('123456789')
    expect((document.getElementById('v8-channel-secret') as HTMLInputElement).value).toBe('synthetic-secret')
  })

  it('①の質問に答えてから②の4つの小さな段へ順に進む', () => {
    render(<NewLineAccountPage />)
    expect(screen.getByText('お店のLINE公式アカウントはありますか？', { selector: 'h2' })).toBeTruthy()
    expect(screen.getByText('質問 1')).toBeTruthy()
    expect(screen.queryByText('このあとの質問')).toBeNull()
    passPrecheck()
    expect(screen.getByText('Messaging APIのチャネルIDとチャネルシークレット', { selector: 'h2' })).toBeTruthy()
    expect(screen.getByText('入力 1 / 4')).toBeTruthy()
    fill('v8-channel-id', '123456789')
    fill('v8-channel-secret', 'synthetic-secret')
    nextStep()
    expect(screen.getByText('プロバイダーID', { selector: 'h2' })).toBeTruthy()
    expect(screen.getByText('入力 2 / 4')).toBeTruthy()
    fill('v8-provider-id', '2005648758')
    nextStep()
    expect(screen.getByText('Webhookの設定', { selector: 'h2' })).toBeTruthy()
    expect(screen.getByText('入力 3 / 4')).toBeTruthy()
    ack('URLを貼り付けて「更新」を押した')
    ack('「Webhookの利用」をONにした')
    ack('「Webhookの再送」をONにした')
    ack('「エラーの統計情報」をONにした')
    // チェックをそろえても自動では進まない。［次のステップ］で進む。
    expect(document.querySelector('[data-connection-input="3"]')).not.toBeNull()
    nextStep()
    expect(screen.getByText('LINEログインのチャネルIDとチャネルシークレット', { selector: 'h2' })).toBeTruthy()
    expect(screen.getByText('入力 4 / 4')).toBeTruthy()
    const providerLink = screen.getByRole('link', { name: 'LINE Developersのプロバイダーを開く' })
    expect(providerLink.getAttribute('href')).toBe('https://developers.line.biz/console/provider/2005648758')
    expect(providerLink.getAttribute('target')).toBe('_blank')
  })

  it('答えた質問は残り、次の質問がその下に出る。選択済みの回答を押し直しても下の質問は消えない', () => {
    render(<NewLineAccountPage />)
    fireEvent.click(precheckChoice('q1', 'はい'))
    const selected = precheckChoice('q1', 'はい')
    expect(selected.checked).toBe(true)
    expect(screen.getByText('いまの友だちを、musuboでもそのまま使いますか？', { selector: 'h2' })).toBeTruthy()
    fireEvent.click(precheckChoice('q2', 'いいえ'))
    fireEvent.click(selected.closest('label')!)
    expect(precheckChoice('q2', 'いいえ').checked).toBe(true)
    expect(screen.getByText('LINEの配信ツールを、ほかに使っていますか？', { selector: 'h2' })).toBeTruthy()
  })

  it('LINE側でやることの印が残っていると次の段へ進めない', () => {
    render(<NewLineAccountPage />)
    passPrecheck()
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
    const step = () => screen.getByRole('button', { name: '接続を確かめる' }) as HTMLButtonElement
    expect(step().disabled).toBe(true)
    ack('このLINE公式アカウントをリンクした')
    expect(step().disabled).toBe(true)
    ack('チャネルを「公開済み」にした')
    expect(step().disabled).toBe(false)
  })

  it('①-1 Q1がいいえなら公式アカウント作成リンクを別タブで出し、先へ進めない', () => {
    render(<NewLineAccountPage />)
    fireEvent.click(precheckChoice('q1', 'いいえ'))
    const link = screen.getByRole('link', { name: /LINE公式アカウントを作る/ })
    expect(link.getAttribute('href')).toBe('https://manager.line.biz/')
    expect(link.getAttribute('target')).toBe('_blank')
    expect((screen.getByRole('button', { name: 'LINE接続へ進む' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('①-9 Q2がはいなら認証済みアカウントの印にチェックするまで進めない', () => {
    render(<NewLineAccountPage />)
    fireEvent.click(precheckChoice('q1', 'はい'))
    expect(screen.getByText('いまの友だちを、musuboでもそのまま使いますか？', { selector: 'h2' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'LINE接続へ進む' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(precheckChoice('q2', 'はい'))
    expect(screen.getByText('いまの友だちを、musuboでもそのまま使いますか？', { selector: 'h2' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'LINE接続へ進む' }) as HTMLButtonElement).disabled).toBe(true)
    ack('認証済みアカウントです')
    expect(screen.getByText('LINEの配信ツールを、ほかに使っていますか？', { selector: 'h2' })).toBeTruthy()
  })

  it('①の条件付き質問を自動で進め、最後の次へだけで②へ進む', () => {
    render(<NewLineAccountPage />)
    fireEvent.click(precheckChoice('q1', 'はい'))
    fireEvent.click(precheckChoice('q2', 'いいえ'))
    expect(screen.getByText('LINEの配信ツールを、ほかに使っていますか？', { selector: 'h2' })).toBeTruthy()
    fireEvent.click(precheckChoice('q4', 'はい'))
    expect(screen.getByText('そのツールは、これからどうしますか？', { selector: 'h2' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'LINE接続へ進む' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(precheckChoice('q5', 'musuboに切り替える'))
    expect(screen.getByText('つなぐ前に知っておくこと')).toBeTruthy()
    next()
    expect(screen.getByText('Messaging APIのチャネルIDとチャネルシークレット', { selector: 'h2' })).toBeTruthy()
  })

  it('前の質問の答えを変更すると、その下の質問は選び直しになる', () => {
    render(<NewLineAccountPage />)
    fireEvent.click(precheckChoice('q1', 'はい'))
    fireEvent.click(precheckChoice('q2', 'いいえ'))
    fireEvent.click(precheckChoice('q4', 'いいえ'))
    expect(screen.getByText('つなぐ前に知っておくこと')).toBeTruthy()
    fireEvent.click(precheckChoice('q2', 'はい'))
    expect(screen.queryByText('つなぐ前に知っておくこと')).toBeNull()
    expect(screen.queryByRole('group', { name: 'LINEの配信ツールを、ほかに使っていますか？' })).toBeNull()
    expect((screen.getByRole('button', { name: 'LINE接続へ進む' }) as HTMLButtonElement).disabled).toBe(true)
    ack('認証済みアカウントです')
    expect(precheckChoice('q4', 'いいえ').checked).toBe(false)
  })

  it('友だちを引き継ぐ場合も人数を再質問しない', () => {
    render(<NewLineAccountPage />)
    fireEvent.click(precheckChoice('q1', 'はい'))
    fireEvent.click(precheckChoice('q2', 'はい'))
    ack('認証済みアカウントです')
    expect(screen.getByText('LINEの配信ツールを、ほかに使っていますか？', { selector: 'h2' })).toBeTruthy()
    expect(screen.queryByText(/友だちの数は50万人/)).toBeNull()
  })

  it('②Step1は Messaging API の2項目を必須にし、マニュアルを別タブで開く', () => {
    render(<NewLineAccountPage />)
    passPrecheck()
    const ids = ['v8-channel-id', 'v8-channel-secret']
    expect(ids.every((id) => (document.getElementById(id) as HTMLInputElement).required)).toBe(true)
    expect(document.getElementById('v8-provider-id')).toBeNull()
    expect(document.getElementById('channel-access-token')).toBeNull()
    expect(document.getElementById('liff-id')).toBeNull()
    /* ②-1は公式アカウントマネージャーからMessaging API設定を開く。 */
    const manager = screen.getByRole('link', { name: /LINE公式アカウントマネージャーを開く/ })
    expect(manager.getAttribute('href')).toBe('https://manager.line.biz/')
    expect(manager.getAttribute('target')).toBe('_blank')
    const manual = screen.getByRole('link', { name: /写真つきの手順を見る/ })
    expect(manual.getAttribute('href')).toBe('/manuals/line-connect/index.html')
    expect(manual.getAttribute('target')).toBe('_blank')
  })

  it('5行で止まった箇所を示し、失敗時は登録できない', async () => {
    calls.connectCheck.mockResolvedValue({
      success: true,
      data: {
        ...checked.data,
        steps: passedSteps.map((item, index) => index === 2
          ? { ...item, state: 'failed', message: 'Webhookの利用をオンにしてください' }
          : index > 2 ? { ...item, state: 'skipped' } : item),
      },
    })
    enterCheckStep()
    fireEvent.click(screen.getByRole('button', { name: '接続を確かめる' }))
    expect(await screen.findByRole('heading', { name: '確かめられなかった項目があります' }, { timeout: 5000 })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'このアカウントを登録する' })).toBeNull()
    expect(screen.getByRole('button', { name: 'もう一度確かめる' })).toBeTruthy()
    expect(calls.connect).not.toHaveBeenCalled()
  })

  it('5つの確認が通ってから登録し、完了画面まで進む', async () => {
    let finishNotice!: (response: { success: boolean; data: { available: boolean } }) => void
    notices.lineRegistration.mockReturnValueOnce(new Promise((resolve) => { finishNotice = resolve }))
    enterCheckStep()
    await runCheck()
    await saveAndFinish()
    const completeHeading = await screen.findByRole('heading', { name: 'LINE公式名を登録しました' })
    await waitFor(() => expect(document.activeElement).toBe(completeHeading))
    expect(calls.connect).toHaveBeenCalledWith(expect.objectContaining({
      name: undefined,
      channelId: '123456789',
      channelSecret: 'synthetic-secret',
      loginChannelId: '2007123456',
      loginChannelSecret: 'synthetic-login-secret',
    }), undefined)
    expect(screen.queryByText('次にすること')).toBeNull()
    expect(screen.getByRole('link', { name: '管理画面を開く' }).getAttribute('href')).toBe('/hq')
    expect(document.body.textContent).not.toContain('synthetic-secret')
    expect(notices.lineRegistration).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '連携する' }))
    await waitFor(() => expect(notices.lineRegistration).toHaveBeenCalled())
    expect(screen.getByText('案内を読み込んでいます…')).toBeTruthy()
    finishNotice({ success: true, data: { available: false } })
    await waitFor(() => expect(document.body.textContent).not.toContain('musubo 運営（契約者専用）'))
  })

  it('登録完了後、連携するを押すと案内が開き、閉じられる', async () => {
    notices.lineRegistration.mockResolvedValue({ success: true, data: {
      available: true, accountName: 'musubo 運営（契約者専用）', basicId: '@musubo', addFriendUrl: 'https://line.me/R/ti/p/@musubo',
      linked: false, code: '123456', codeExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    } })
    enterCheckStep()
    await runCheck()
    await saveAndFinish()
    await screen.findByRole('heading', { name: 'LINE公式名を登録しました' })
    expect(notices.lineRegistration).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '連携する' }))
    await screen.findByText('123456')
    fireEvent.click(screen.getByRole('button', { name: '閉じる', exact: true }))
    await waitFor(() => expect(screen.queryByText('123456')).toBeNull())
    expect(notices.lineRegistration).toHaveBeenCalledTimes(1)
  })

  it('探索中の棒には値を出さず、完了後は人数と満タンの棒を表示する', async () => {
    let finishStep!: (value: unknown) => void
    calls.connect.mockResolvedValue({
      success: true,
      data: {
        ...checked.data,
        id: 'verified-account',
        followerImport: { capability: 'available', phase: 'importing_ids' },
      },
    })
    /* 画面を開いている間は step で続きを進める（読むだけでは自動処理を待つことになる）。 */
    calls.stepFollowerImport.mockImplementation(() => new Promise((resolve) => { finishStep = resolve }))
    calls.followerImportState.mockResolvedValue({ success: true, data: {
      capability: 'available', phase: 'importing_ids', received: 0, imported: 0,
      alreadyPresent: 0, reactivated: 0, claimedUnassigned: 0, conflicts: 0, invalid: 0,
      profilesProcessed: 0, profilesUpdated: 0,
    } })
    calls.connectCheck.mockResolvedValueOnce({ success: true, data: { ...checked.data, followerImport: { capability: 'available', phase: 'not_started' } } })
    enterCheckStep()
    await runCheck()
    fireEvent.click(screen.getByRole('button', { name: '友だちの引き継ぎを変更する' }))
    await saveAndFinish()
    await screen.findByText('人数を確認中')
    const progress = screen.getByRole('progressbar', { name: '友だちの引き継ぎ進捗' })
    expect(progress.getAttribute('aria-valuenow')).toBeNull()
    expect(progress.getAttribute('aria-valuetext')).toBe('対象人数を確認中')
    expect(progress.childElementCount).toBe(0)
    expect(screen.queryByRole('link', { name: '登録したアカウントを見る' })).toBeNull()
    await waitFor(() => expect(calls.stepFollowerImport).toHaveBeenCalled())
    finishStep({ success: true, data: {
      state: { capability: 'available', phase: 'completed', received: 10, imported: 10, profilesProcessed: 10, profilesUpdated: 10 },
      busy: false, profilesFetched: 10,
    } })
    await within(screen.getByRole('region', { name: '友だちの引き継ぎ' })).findByText('完了')
    expect(screen.getByRole('progressbar', { name: '友だちの引き継ぎ進捗' }).getAttribute('aria-valuenow')).toBe('10')
    expect(screen.getByText('10 / 10 人')).toBeTruthy()
  })

  it('Penの進行中は前日集計と現在の4人を区別し、1人処理で棒を25%にする', async () => {
    calls.connect.mockResolvedValue({ success: true, data: {
      ...checked.data, id: 'partial-account',
      verification: { ...checked.data.verification, followerTotal: 2 },
      followerImport: { capability: 'available', phase: 'importing_ids' },
    } })
    calls.stepFollowerImport
      .mockResolvedValueOnce({ success: true, data: { state: {
        capability: 'available', phase: 'hydrating_profiles', received: 4,
        imported: 1, alreadyPresent: 0, profilesProcessed: 0, profilesUpdated: 0,
      }, busy: true, profilesFetched: 0 } })
      .mockImplementation(() => new Promise(() => {}))
    calls.connectCheck.mockResolvedValueOnce({ success: true, data: { ...checked.data, followerImport: { capability: 'available', phase: 'not_started' } } })
    enterCheckStep()
    await runCheck()
    fireEvent.click(screen.getByRole('button', { name: '友だちの引き継ぎを変更する' }))
    await saveAndFinish()
    await screen.findByText('1 / 4 人')
    expect(screen.queryByText('1 / 2 人')).toBeNull()
    const progress = screen.getByRole('progressbar', { name: '友だちの引き継ぎ進捗' })
    expect(progress.getAttribute('aria-valuenow')).toBe('1')
    expect(progress.getAttribute('aria-valuemax')).toBe('4')
    expect(progress.firstElementChild?.getAttribute('style')).toContain('scaleX(0.25)')
  })

  it('引き継ぎ要求が失敗しても理由を示し、画面を開いている間に再試行する', async () => {
    calls.followerImportState.mockImplementation(() => new Promise(() => {}))
    calls.connect.mockResolvedValue({
      success: true,
      data: { ...checked.data, id: 'retry-account', followerImport: { capability: 'available', phase: 'importing_ids' } },
    })
    calls.stepFollowerImport
      .mockResolvedValueOnce({ success: false, error: 'temporarily_unavailable' })
      .mockResolvedValueOnce({ success: true, data: { state: {
        capability: 'available', phase: 'completed', received: 4, imported: 3, alreadyPresent: 1,
        profilesProcessed: 4, profilesUpdated: 3,
      }, busy: false, profilesFetched: 3 } })
    calls.connectCheck.mockResolvedValueOnce({ success: true, data: { ...checked.data, followerImport: { capability: 'available', phase: 'not_started' } } })
    enterCheckStep()
    await runCheck()
    fireEvent.click(screen.getByRole('button', { name: '友だちの引き継ぎを変更する' }))
    await saveAndFinish()
    await screen.findByText('進み具合を確認できません。状態を再確認してください。')
    expect(screen.getByRole('progressbar', { name: '友だちの引き継ぎ進捗' }).childElementCount).toBe(0)
    expect(screen.getByRole('button', { name: '状態を再確認' })).toBeTruthy()
    await waitFor(() => expect(calls.stepFollowerImport).toHaveBeenCalledTimes(2), { timeout: 6500 })
    await within(screen.getByRole('region', { name: '友だちの引き継ぎ' })).findByText('完了')
    expect(screen.getByRole('progressbar', { name: '友だちの引き継ぎ進捗' }).getAttribute('aria-valuenow')).toBe('4')
  })
})
