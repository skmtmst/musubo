// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    search: 'id=acc-a',
    get: vi.fn(),
    list: vi.fn(),
    getTestRecipients: vi.fn(),
    update: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/settings/accounts/detail',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-a', setSelectedAccountId: vi.fn(), accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/ops-status-access', () => ({
  OPS_STATUS_PATH: '/ops-status',
  useOpsStatusVisible: () => false,
}))
vi.mock('./senders-card', () => ({ default: () => null }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: {
        ...actual.api.lineAccounts,
        get: (...args: unknown[]) => fx.get(...args),
        list: (...args: unknown[]) => fx.list(...args),
        update: (...args: unknown[]) => fx.update(...args),
      },
      accountSettings: {
        ...actual.api.accountSettings,
        getTestRecipients: (...args: unknown[]) => fx.getTestRecipients(...args),
      },
    },
  }
})

import AccountDetailV8 from './detail'
import { EditDialog } from './dialogs'
import type { AccountDetailView } from './view'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeAccount = (id: string, name: string): AccountDetailView => ({
  id,
  name,
  channelId: `ch-${id}`,
  isActive: true,
  isDefault: false,
  timezone: 'Asia/Tokyo',
  loginChannelId: null,
  liffId: null,
  ogSiteName: null,
  ogDefaultDescription: null,
  ogDefaultImageUrl: null,
  friendCapacity: null,
  capacityWarnAt: null,
  iconUrl: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  stats: { friendCount: 10 },
} as unknown as AccountDetailView)

beforeEach(() => {
  vi.clearAllMocks()
  fx.search = 'id=acc-a'
  fx.list.mockResolvedValue({ success: true, data: [] })
  fx.getTestRecipients.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
})

describe('アカウント詳細ダイアログの対象切替時のロック保持と完了照合', () => {
  it('アカウントAの登録内容保存中にアカウントBの編集窓へ切り替えるとAの完了でBの窓を閉じず、Aへ戻しても通信完了まで二重送信しない', async () => {
    const holdA = deferred<{ success: boolean }>()
    fx.update.mockReturnValue(holdA.promise)
    const accA = makeAccount('acc-a', 'A店アカウント')
    const accB = makeAccount('acc-b', 'B店アカウント')
    const onClose = vi.fn()
    const onSaved = vi.fn()

    const view = render(<EditDialog account={accA} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    fireEvent.change(screen.getByLabelText(/アカウント名/), { target: { value: 'A店アカウント改' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))

    view.rerender(<EditDialog account={accB} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    expect(screen.getByDisplayValue('B店アカウント')).toBeTruthy()

    view.rerender(<EditDialog account={accA} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    fireEvent.change(screen.getByLabelText(/アカウント名/), { target: { value: 'A店アカウント改2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(fx.update).toHaveBeenCalledTimes(1)

    view.rerender(<EditDialog account={accB} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    onClose.mockClear()
    onSaved.mockClear()

    await act(async () => {
      holdA.resolve({ success: true })
      await Promise.resolve()
    })

    expect(onClose).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('B店アカウント')).toBeTruthy()
  })

  it('実際の親ページ AccountDetailV8 で保存中に A→B（読込中の早期 return）→A と戻しても A への更新 API を2回呼ばず、B での完了も B の窓を閉じない', async () => {
    const holdUpdateA = deferred<{ success: boolean }>()
    const holdGetB = deferred<{ success: boolean; data: AccountDetailView }>()
    const accA = makeAccount('acc-a', 'A店アカウント')
    const accB = makeAccount('acc-b', 'B店アカウント')

    fx.get.mockImplementation((targetId: string) => {
      if (targetId === 'acc-a') return Promise.resolve({ success: true, data: accA })
      return holdGetB.promise
    })
    fx.update.mockReturnValue(holdUpdateA.promise)

    const view = render(<AccountDetailV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '編集する' }))
    fireEvent.change(await screen.findByLabelText(/アカウント名/), { target: { value: 'A店アカウント改' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))

    // ?id=acc-b に切り替え → get('acc-b') が保留中なので detail.tsx:215 の読込早期 return を通り、EditDialog ラッパーごと破棄される
    fx.search = 'id=acc-b'
    view.rerender(<AccountDetailV8 />)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // ?id=acc-a に戻す → 再マウントされた EditDialog を開いて再度保存しても、通信中のロックが残り2回目の API は呼ばれない
    fx.search = 'id=acc-a'
    view.rerender(<AccountDetailV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '編集する' }))
    fireEvent.change(await screen.findByLabelText(/アカウント名/), { target: { value: 'A店アカウント改2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(fx.update).toHaveBeenCalledTimes(1)

    // 再び ?id=acc-b へ移り、B の読込完了後に B の編集窓を開いてから A の保存が完了しても、B の窓は閉じず B の再読込も邪魔しない
    fx.search = 'id=acc-b'
    view.rerender(<AccountDetailV8 />)
    await act(async () => {
      holdGetB.resolve({ success: true, data: accB })
      await Promise.resolve()
    })
    fireEvent.click(await screen.findByRole('button', { name: '編集する' }))
    expect(await screen.findByDisplayValue('B店アカウント')).toBeTruthy()
    const getCallsBeforeResolveA = fx.get.mock.calls.length

    await act(async () => {
      holdUpdateA.resolve({ success: true })
      await Promise.resolve()
    })

    expect(screen.getByDisplayValue('B店アカウント')).toBeTruthy()
    expect(fx.get.mock.calls.length).toBe(getCallsBeforeResolveA)
  })
})
