// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

const mocks = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
  return {
    accountId: 'acc-1' as string | null,
    aiGet: vi.fn(),
    aiSave: vi.fn(),
    getCustomerLook: vi.fn(),
    saveCustomerLook: vi.fn(),
  }
})
vi.mock('@/lib/api/helpers/gap3', () => ({ accountAiFeaturesApi: { get: mocks.aiGet, save: mocks.aiSave } }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/settings/customer-look',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: mocks.accountId,
    accounts: [
      { id: 'acc-1', name: '本店LINE' },
      { id: 'acc-2', name: '支店LINE' },
    ],
  }),
}))
vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return { ...actual, useStaffRole: () => 'owner', canManageRole: (r: string | null) => r === 'owner' || r === 'admin' }
})
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      accountSettings: {
        ...actual.api.accountSettings,
        getCustomerLook: mocks.getCustomerLook,
        saveCustomerLook: mocks.saveCustomerLook,
      },
    },
  }
})
vi.mock('@/components/shared/customer-look-preview', () => ({ default: () => null }))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}))

import { ApiError } from '@/lib/api'
import { DEFAULT_CUSTOMER_LOOK } from '@line-crm/shared'
import AiFeatures from './ai-features'
import CustomerLookScreen from '../customer-look/screen'
import SnsConnectionList from '../sns/connection-list'
import type { SnsServiceSlots } from '../sns/connection-slots'

const item = (feature: 'banner' | 'google_review', enabled = false, version = 0) => ({
  feature,
  enabled,
  version,
  consentAt: null,
  consentBy: null,
  disclosureVersion: null,
})

beforeEach(() => {
  mocks.accountId = 'acc-1'
  mocks.aiGet.mockReset().mockResolvedValue({
    success: true,
    data: { items: [item('banner'), item('google_review')], disclosure: '同意文', disclosureVersion: 'v1' },
  })
  mocks.aiSave.mockReset()
  mocks.getCustomerLook.mockReset().mockResolvedValue({
    success: true,
    data: { look: DEFAULT_CUSTOMER_LOOK, version: 1 },
  })
  mocks.saveCustomerLook.mockReset()
})

afterEach(() => {
  cleanup()
  forgetSessionSnapshot()
  vi.clearAllMocks()
})

describe('AI機能同意・お客さま画面デザイン・SNS接続一覧の処理中スピナーと非連動', () => {
  it('AI機能の「同意してオンにする」を二度押ししても1回しか保存されず、処理中にスピナーが出て失敗時に戻る', async () => {
    let rejectSave!: (reason?: unknown) => void
    mocks.aiSave.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectSave = reject }),
    )

    render(<AiFeatures accountId="acc-1" canManage />)
    fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))

    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '内容に同意します' }))

    const confirmBtn = within(dialog).getByRole('button', { name: '同意してオンにする' })
    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)

    expect(mocks.aiSave).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: /同意してオンにする|保存しています/ }).getAttribute('aria-busy')).toBe('true')
    })

    await act(async () => {
      rejectSave(new Error('network'))
    })

    await waitFor(() => {
      const recovered = within(dialog).getByRole('button', { name: '同意してオンにする' }) as HTMLButtonElement
      expect(recovered.getAttribute('aria-busy')).not.toBe('true')
      expect(recovered.disabled).toBe(false)
    })
  })

  it('お客さま画面デザインの競合時「最新を読み直す」を押すと「最新を読み直す」だけスピナーが出て、隣の「保存する」は連動して回らない（SNS接続一覧の行内ボタンも非連動）', async () => {
    mocks.saveCustomerLook.mockRejectedValueOnce(new ApiError(409, 'conflict', 'version_conflict'))
    render(<CustomerLookScreen />)

    const toggle = await screen.findByRole('switch', { name: /満席の日・満席の時間を表示する/ })
    fireEvent.click(toggle)
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))

    const reloadBtn = await screen.findByRole('button', { name: '最新を読み直す' })
    let resolveReload!: (value: unknown) => void
    mocks.getCustomerLook.mockImplementationOnce(
      () => new Promise((resolve) => { resolveReload = resolve }),
    )

    fireEvent.click(reloadBtn)
    fireEvent.click(reloadBtn)

    // 初回1回＋最新読み直し1回の計2回だけ（二度押しで3回目が出ない）
    expect(mocks.getCustomerLook).toHaveBeenCalledTimes(2)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /最新を読み直す|読み込んでいます/ }).getAttribute('aria-busy')).toBe('true')
    })
    // 隣の「保存する」は連動して回らない
    expect(screen.getByRole('button', { name: '保存する' }).getAttribute('aria-busy')).not.toBe('true')

    await act(async () => {
      resolveReload({ success: true, data: { look: DEFAULT_CUSTOMER_LOOK, version: 2 } })
    })
    cleanup()

    const slots: SnsServiceSlots = {
      service: 'googleBusiness',
      connections: [
        { id: 'gc-1', service: 'googleBusiness', name: '本店', meta: [], state: 'connected', primary: true, version: 1 },
        { id: 'gc-2', service: 'googleBusiness', name: '二号店', meta: [], state: 'expired', primary: false, version: 1 },
        { id: 'gc-3', service: 'googleBusiness', name: '三号店', meta: [], state: 'connected', primary: false, version: 1 },
      ],
    }

    let resolvePrimary!: () => void
    const onSetPrimary = vi.fn(() => new Promise<void>((resolve) => { resolvePrimary = resolve }))
    const onReconnect = vi.fn(() => Promise.resolve())

    render(
      <SnsConnectionList
        slots={slots}
        canManage
        onSetPrimary={onSetPrimary}
        onReconnect={onReconnect}
      />,
    )

    const row2 = document.querySelector('[data-connection-id="gc-2"]') as HTMLElement
    const row3 = document.querySelector('[data-connection-id="gc-3"]') as HTMLElement

    const primary2 = within(row2).getByRole('button', { name: '主連携にする' })
    const reconnect2 = within(row2).getByRole('button', { name: 'つなぎ直す' })
    const primary3 = within(row3).getByRole('button', { name: '主連携にする' })

    fireEvent.click(primary2)

    expect(onSetPrimary).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(primary2.getAttribute('aria-busy')).toBe('true')
    })
    expect(reconnect2.getAttribute('aria-busy')).not.toBe('true')
    expect(primary3.getAttribute('aria-busy')).not.toBe('true')

    await act(async () => {
      resolvePrimary()
    })
    await waitFor(() => {
      expect(primary2.getAttribute('aria-busy')).not.toBe('true')
    })
  })

  it('お客さま画面デザインで店Aの競合後に「最新を読み直す」の通信中に店Bへ切り替えると読み直し状態が戻り、店Bの「保存する」「キャンセル」が押せて古い通信完了も店Bに触らない', async () => {
    mocks.saveCustomerLook.mockRejectedValueOnce(new ApiError(409, 'conflict', 'version_conflict'))
    const { rerender } = render(<CustomerLookScreen />)

    const toggleA = await screen.findByRole('switch', { name: /満席の日・満席の時間を表示する/ })
    fireEvent.click(toggleA)
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))

    const reloadBtnA = await screen.findByRole('button', { name: '最新を読み直す' })
    let rejectReloadA!: (reason?: unknown) => void
    mocks.getCustomerLook.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectReloadA = reject }),
    )

    fireEvent.click(reloadBtnA)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /最新を読み直す|読み込んでいます/ }).getAttribute('aria-busy')).toBe('true')
    })

    // 店Aの「最新を読み直す」がまだ終わっていない状態で店B（acc-2）へ切り替える
    mocks.accountId = 'acc-2'
    mocks.getCustomerLook.mockResolvedValueOnce({
      success: true,
      data: { look: DEFAULT_CUSTOMER_LOOK, version: 5 },
    })
    rerender(<CustomerLookScreen />)

    const toggleB = await screen.findByRole('switch', { name: /満席の日・満席の時間を表示する/ })
    fireEvent.click(toggleB)

    const saveBtnB = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
    const cancelBtnB = screen.getByRole('button', { name: 'キャンセル' }) as HTMLButtonElement
    expect(saveBtnB.disabled).toBe(false)
    expect(saveBtnB.getAttribute('aria-busy')).not.toBe('true')
    expect(cancelBtnB.disabled).toBe(false)

    // 後から店Aの古い読み直し通信が失敗して終わっても、店Bのエラーやボタン状態に影響しない
    await act(async () => {
      rejectReloadA(new Error('stale store A failure'))
    })
    expect(screen.queryByText(/stale store A failure|最新のデザインを読み込めませんでした/)).toBeNull()
    expect((screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'キャンセル' }) as HTMLButtonElement).disabled).toBe(false)
  })
})
