// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ACCOUNT_STYLES, AVAILABLE_ACCOUNT_STYLES } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { STYLE_READY, styleReadyFor } from '@/v8/onboarding/style-choice-step'
import StyleSetupWizard from '@/v8/onboarding/wizard'
import { ViewDrawer } from '@/v8/style-dashboard/settings-panels'
import { confirmConnectionInput } from '@/test-utils/line-connection-input'
import { precheckChoice } from '@/test-utils/precheck-choice'
import NewLineAccountPage from '@/app/accounts/new/page'

const calls = vi.hoisted(() => ({
  connectCheck: vi.fn(),
  connect: vi.fn(),
  stepFollowerImport: vi.fn(),
  list: vi.fn(),
  registrationResume: vi.fn(),
  registrationReceipt: vi.fn(),
  get: vi.fn(),
  styleGet: vi.fn(),
  styleSave: vi.fn(),
  starterSet: vi.fn(),
  starterItems: vi.fn(),
}))
const notices = vi.hoisted(() => ({ lineRegistration: vi.fn() }))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'acc-1',
    accounts: [{ id: 'acc-1', name: '見本店舗' }],
    selectedAccount: { id: 'acc-1', name: '見本店舗' },
    setSelectedAccountId: vi.fn(),
  }),
}))
vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      lineAccounts: calls,
      hqNotices: notices,
      friends: { list: async () => ({ success: true, data: { total: 0 } }) },
      lineAccountTags: { list: async () => ({ success: true, data: [] }) },
      staff: { list: async () => ({ success: true, data: [] }) },
    },
  }
})
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,QR' } }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/accounts/new',
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/api/helpers/styles', () => ({
  styleApi: {
    get: calls.styleGet,
    save: calls.styleSave,
    starterSet: calls.starterSet,
    starterItems: calls.starterItems,
  },
}))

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
    displayName: '見本公式名',
    pictureUrl: null,
    basicId: '@sample',
    liffId: '2007123456-auto',
    followerImport: { capability: 'unavailable', phase: 'not_started' },
    remainingActions: [],
  },
}

const preparingStyleError = () =>
  new ApiError(
    422,
    'このスタイルは準備中です。利用できるスタイルを選んでください。',
    'style_not_available',
    undefined,
    'req-style-1',
    undefined,
    { style: 'このスタイルは準備中です。利用できるスタイルを選んでください。' },
  )

beforeEach(() => {
  vi.clearAllMocks()
  document.documentElement.dataset.theme = 'v8'
  calls.connectCheck.mockResolvedValue(checked)
  calls.connect.mockResolvedValue({ success: true, data: { ...checked.data, id: 'new-account' } })
  calls.list.mockResolvedValue({ success: true, data: [] })
  calls.registrationResume.mockRejectedValue(new ApiError(404, 'LINE_ACCOUNT_NOT_FOUND'))
  calls.registrationReceipt.mockResolvedValue({ success: true, data: { status: 'waiting', receivedAt: null } })
  calls.styleGet.mockResolvedValue({ success: true, data: { style: 'standard', styleSelected: false, version: 0 } })
  calls.styleSave.mockResolvedValue({ success: true, data: { version: 2 } })
  notices.lineRegistration.mockResolvedValue({ success: true, data: { available: false } })
})

afterEach(() => {
  cleanup()
  window.localStorage?.clear()
  delete document.documentElement.dataset.theme
})

function enterConnectionCheckStep() {
  render(<NewLineAccountPage />)
  fireEvent.click(precheckChoice('q1', 'はい'))
  fireEvent.click(precheckChoice('q2', 'いいえ'))
  fireEvent.click(precheckChoice('q4', 'いいえ'))
  fireEvent.click(screen.getByRole('button', { name: 'LINE接続へ進む' }))
  fireEvent.change(document.getElementById('v8-channel-id')!, { target: { value: '123456789' } })
  fireEvent.change(document.getElementById('v8-channel-secret')!, { target: { value: 'synthetic-secret' } })
  confirmConnectionInput()
  fireEvent.change(document.getElementById('v8-provider-id')!, { target: { value: '2005648758' } })
  confirmConnectionInput()
  fireEvent.click(screen.getByRole('checkbox', { name: 'URLを貼り付けて「更新」を押した' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '「Webhookの利用」をONにした' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '「Webhookの再送」をONにした' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '「エラーの統計情報」をONにした' }))
  confirmConnectionInput()
  fireEvent.change(document.getElementById('v8-login-channel-id')!, { target: { value: '2007123456' } })
  fireEvent.change(document.getElementById('v8-login-channel-secret')!, { target: { value: 'synthetic-login-secret' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'このLINE公式アカウントをリンクした' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'チャネルを「公開済み」にした' }))
  confirmConnectionInput()
}

function ViewDrawerHarness({ onSaveStyle }: { onSaveStyle: (style: string) => Promise<void> }) {
  const errors = useSaveFormErrors()
  return (
    <SaveErrorScope errors={errors}>
      <ViewDrawer
        open
        industry="restaurant"
        busy={false}
        layout={{
          base: '飲食店',
          changed: 0,
          cards: [{ id: 'today-seats', label: '今日の席', on: true, locked: false }],
          metricsCustomized: false,
          metricIds: ['bookings'],
          version: 1,
        }}
        defaultMetrics={[{ id: 'bookings', metricId: 'bookings', label: '予約', value: 0, unit: '件' }]}
        onClose={() => {}}
        onSave={() => {}}
        onReset={() => {}}
        onChangeStyle={(next) => {
          void onSaveStyle(next).catch((err) => {
            errors.capture(err)
          })
        }}
      />
    </SaveErrorScope>
  )
}

describe('スタイル利用可否の単一正本と日本語理由の表示', () => {
  it('画面の STYLE_READY は共有の AVAILABLE_ACCOUNT_STYLES と同一の正本を参照し hotel を含まない', () => {
    expect(STYLE_READY).toBe(AVAILABLE_ACCOUNT_STYLES)
    expect([...STYLE_READY]).toEqual(['standard', 'restaurant'])
    expect(STYLE_READY as readonly string[]).not.toContain('hotel')
    expect(styleReadyFor('https://stg-api.musubo.jp')).toEqual(ACCOUNT_STYLES)
    expect(styleReadyFor('https://api.musubo.jp')).toBe(AVAILABLE_ACCOUNT_STYLES)
  })

  it('アカウント登録の接続確認と保存で準備中スタイル拒否が返ると、日本語の理由を表示する', async () => {
    calls.connectCheck.mockRejectedValueOnce(preparingStyleError())
    enterConnectionCheckStep()
    fireEvent.click(screen.getByRole('button', { name: '接続を確かめる' }))
    await screen.findByText(/このスタイルは準備中です/)

    calls.connectCheck.mockResolvedValueOnce(checked)
    calls.connect.mockRejectedValueOnce(preparingStyleError())
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'このアカウントを登録する' })).toBeTruthy(), { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'このアカウントを登録する' }))

    await screen.findByText(/このスタイルは準備中です/)
    expect(calls.registrationResume).not.toHaveBeenCalled()
    expect(calls.list).not.toHaveBeenCalled()
  })

  it('スタイル変更のウィザードと表示変更ドロワーで準備中スタイル拒否が返ると、日本語の理由を表示する', async () => {
    calls.styleSave.mockRejectedValueOnce(preparingStyleError())
    render(
      <StyleSetupWizard
        accountId="acc-1"
        state={{ style: 'standard', styleSelected: true, styleMode: 'configured', version: 1, answers: {} }}
        styleOnly
        onClose={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /^飲食店/ }))
    fireEvent.click(screen.getByRole('button', { name: 'このスタイルにする' }))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await screen.findByText(/このスタイルは準備中です/)

    cleanup()
    const rejectStyle = vi.fn(async () => {
      throw preparingStyleError()
    })
    render(<ViewDrawerHarness onSaveStyle={rejectStyle} />)
    fireEvent.click(screen.getByRole('button', { name: /型を変更する/ }))
    fireEvent.click(screen.getByRole('button', { name: 'この型にする' }))
    await screen.findByText('このスタイルは準備中です。利用できるスタイルを選んでください。')
    expect(rejectStyle).toHaveBeenCalledWith('salon')
  })
})
