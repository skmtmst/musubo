// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    accountId: 'acc-1',
    mappings: vi.fn(),
    saveMapping: vi.fn(),
    listPlatforms: vi.fn(),
    createPlatform: vi.fn(),
    connectPlatform: vi.fn(),
    adCosts: vi.fn(),
    entryRoutes: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inflow-links',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, selectedAccount: { id: fx.accountId, name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('./use-ad-logs', () => ({
  useAdLogs: () => ({
    selectedAccountId: fx.accountId,
    loading: false,
    failed: false,
    unavailable: false,
    platforms: [],
    logs: [],
    total: 0,
    reload: vi.fn(),
  }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      adPlatforms: {
        ...actual.api.adPlatforms,
        mappings: (...args: unknown[]) => fx.mappings(...args),
        saveMapping: (...args: unknown[]) => fx.saveMapping(...args),
        list: (...args: unknown[]) => fx.listPlatforms(...args),
        create: (...args: unknown[]) => fx.createPlatform(...args),
        connect: (...args: unknown[]) => fx.connectPlatform(...args),
      },
      adCosts: {
        ...actual.api.adCosts,
        list: (...args: unknown[]) => fx.adCosts(...args),
      },
      entryRoutes: {
        ...actual.api.entryRoutes,
        list: (...args: unknown[]) => fx.entryRoutes(...args),
      },
    },
  }
})

import AdConnectionsV8 from './ad-connections'
import AdsV8 from './ads'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  fx.mappings.mockResolvedValue({
    success: true,
    data: [
      { pointId: 'pt-1', pointName: '予約完了', provider: 'google', mode: 'manual', eventName: 'Purchase1', googleActionId: '111', automaticEventName: 'Schedule', version: 1 },
      { pointId: 'pt-2', pointName: '会員登録', provider: 'google', mode: 'manual', eventName: 'Signup1', googleActionId: '222', automaticEventName: 'CompleteRegistration', version: 1 },
    ],
  })
  fx.listPlatforms.mockResolvedValue({ success: true, data: [] })
  fx.adCosts.mockResolvedValue({ success: true, data: { rows: [], platforms: [], manualEntries: [], conversionCost: null } })
  fx.entryRoutes.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
})

describe('広告連携・対応窓の店切替アンマウント時のロック保持と完了照合', () => {
  it('広告とのつなぎで対応保存の通信中に店A→店B→店Aと戻って編集窓を開き直しても通信完了まで二重保存せず、別項目の編集窓も閉じない', async () => {
    const holdSave = deferred<{ success: boolean }>()
    fx.saveMapping.mockReturnValue(holdSave.promise)

    const view = render(<AdConnectionsV8 />)
    await screen.findByText('予約完了')
    fireEvent.click(screen.getByRole('button', { name: '予約完了 googleの対応を編集' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存' }))
    await waitFor(() => expect(fx.saveMapping).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<AdConnectionsV8 />)
    fx.accountId = 'acc-1'
    view.rerender(<AdConnectionsV8 />)
    await screen.findByText('予約完了')

    fireEvent.click(screen.getByRole('button', { name: '予約完了 googleの対応を編集' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存' }))
    expect(fx.saveMapping).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getAllByRole('button', { name: /キャンセル|閉じる/ })[0])
    fireEvent.click(screen.getByRole('button', { name: '会員登録 googleの対応を編集' }))
    expect(screen.getByDisplayValue('Signup1')).toBeTruthy()

    await act(async () => {
      holdSave.resolve({ success: true })
      await Promise.resolve()
    })

    expect(screen.getByDisplayValue('Signup1')).toBeTruthy()
  })

  it('広告接続窓で接続確認の通信中に店A→店B→店Aと戻って窓を開き直しても通信完了まで二重送信しない', async () => {
    const holdConnect = deferred<{ success: boolean }>()
    fx.createPlatform.mockResolvedValue({ success: true, data: { id: 'plat-1', name: 'meta', config: {}, secretKeys: [] } })
    fx.connectPlatform.mockReturnValue(holdConnect.promise)

    const view = render(<AdsV8 />)
    const connectButtons = await screen.findAllByRole('button', { name: /つなぐ/ })
    fireEvent.click(connectButtons[0])
    fireEvent.change(await screen.findByLabelText('広告アカウントID'), { target: { value: 'act_1' } })
    if (screen.queryByLabelText('ピクセルID')) {
      fireEvent.change(screen.getByLabelText('ピクセルID'), { target: { value: 'px_1' } })
      fireEvent.change(screen.getByLabelText('アクセストークン'), { target: { value: 'tok_1' } })
    } else {
      fireEvent.change(screen.getByLabelText('コンバージョンアクションID'), { target: { value: 'ca_1' } })
      fireEvent.change(screen.getByLabelText('アクセストークン'), { target: { value: 'tok_1' } })
      fireEvent.change(screen.getByLabelText('開発者トークン'), { target: { value: 'dev_1' } })
    }
    fireEvent.click(screen.getByRole('button', { name: '接続を確認してつなぐ' }))
    await waitFor(() => expect(fx.createPlatform).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<AdsV8 />)
    fx.accountId = 'acc-1'
    view.rerender(<AdsV8 />)
    const connectButtonsAgain = await screen.findAllByRole('button', { name: /つなぐ/ })
    fireEvent.click(connectButtonsAgain[0])
    fireEvent.change(await screen.findByLabelText('広告アカウントID'), { target: { value: 'act_1' } })
    if (screen.queryByLabelText('ピクセルID')) {
      fireEvent.change(screen.getByLabelText('ピクセルID'), { target: { value: 'px_1' } })
      fireEvent.change(screen.getByLabelText('アクセストークン'), { target: { value: 'tok_1' } })
    } else {
      fireEvent.change(screen.getByLabelText('コンバージョンアクションID'), { target: { value: 'ca_1' } })
      fireEvent.change(screen.getByLabelText('アクセストークン'), { target: { value: 'tok_1' } })
      fireEvent.change(screen.getByLabelText('開発者トークン'), { target: { value: 'dev_1' } })
    }
    fireEvent.click(screen.getByRole('button', { name: '接続を確認してつなぐ' }))
    expect(fx.createPlatform).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdConnect.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
