// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = 'http://worker.test'
})
const calls = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  preflight: vi.fn(),
  distribute: vi.fn(),
  accounts: vi.fn(),
  folders: vi.fn(),
  resources: vi.fn(),
}))
vi.mock('@/components/shared/hq-account-picker', () => ({
  useHqAccountFolders: () => ({ folders: [], membership: new Map([['account-1', { folderId: null, folder: null }]]), failed: false }),
}))
vi.mock('@/lib/api/helpers/hq-deliveries', () => ({ hqDeliveriesApi: calls }))
vi.mock('@/lib/hq-templates-api', () => ({ hqTemplatesApi: { accounts: calls.accounts, folders: { list: calls.folders } } }))
vi.mock('@/lib/api/helpers/hq-resource-search', () => ({ searchHqTemplateResources: calls.resources }))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => 'owner',
  canManageRole: (value: string) => value === 'owner' || value === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))

import HqDeliveryConsole from './console'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const row1 = {
  id: 'delivery-1',
  name: '追加のお礼',
  description: null,
  template_type: 'friend_add_rule',
  revision: 2,
  distributed_account_count: 0,
  content_summary: '本文1',
  distributed_account_names: [],
  distributed_account_more: 0,
}
const row2 = {
  ...row1,
  id: 'delivery-2',
  name: '再来店のご案内',
  content_summary: '本文2',
}
const detail1 = {
  template: row1,
  definition: {
    schemaVersion: 1,
    references: [],
    settings: { name: '店での名前', friendKind: 'first_time', priority: 0, definition: { messageText: '最初の本文', routeIds: [], actions: [] } },
  },
}

beforeEach(() => {
  vi.resetAllMocks()
  calls.list.mockResolvedValue([row1, row2])
  calls.detail.mockResolvedValue(structuredClone(detail1))
  calls.accounts.mockResolvedValue([{ id: 'account-1', name: '本店' }])
  calls.folders.mockResolvedValue([])
})

afterEach(cleanup)

describe('統括・設定配布コンソールの処理中スピナーと連動防止', () => {
  it('一覧の行名ボタンを押すとその行だけスピナーが出て、他行は連動して回らず、失敗時に元へ戻る', async () => {
    const hold = deferred<never>()
    calls.detail.mockReturnValueOnce(hold.promise)

    render(<HqDeliveryConsole type="friend_add_rule" />)
    const btn1 = await screen.findByRole('button', { name: '追加のお礼', exact: true })
    const btn2 = screen.getByRole('button', { name: '再来店のご案内', exact: true })

    fireEvent.click(btn1)
    fireEvent.click(btn1)

    expect(calls.detail).toHaveBeenCalledTimes(1)
    expect(btn1.getAttribute('aria-busy')).toBe('true')
    expect(btn2.getAttribute('aria-busy')).toBeNull()

    await act(async () => {
      hold.reject(new Error('取得失敗'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(btn1.getAttribute('aria-busy')).toBeNull()
      expect((btn1 as HTMLButtonElement).disabled).toBe(false)
    })
  })

  it('配布先選択で「選んだ1アカウントを確かめる」を押すと処理中に「確認中…」スピナーが出て二重送信を防ぎ、失敗時に戻る', async () => {
    render(<HqDeliveryConsole type="friend_add_rule" />)
    fireEvent.click(await screen.findByRole('button', { name: '「追加のお礼」の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'アカウントへ配る' }))

    const checkbox = await screen.findByRole('checkbox', { name: '本店' })
    fireEvent.click(checkbox)

    const hold = deferred<never>()
    calls.preflight.mockReturnValueOnce(hold.promise)

    const checkBtn = screen.getByRole('button', { name: '選んだ1アカウントを確かめる' })
    fireEvent.click(checkBtn)
    fireEvent.click(checkBtn)

    expect(calls.preflight).toHaveBeenCalledTimes(1)
    expect(checkBtn.getAttribute('aria-busy')).toBe('true')
    expect(checkBtn.textContent).toContain('確認中…')

    await act(async () => {
      hold.reject(new Error('確認失敗'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(checkBtn.getAttribute('aria-busy')).toBeNull()
      expect((checkBtn as HTMLButtonElement).disabled).toBe(false)
      expect(checkBtn.textContent).toContain('選んだ1アカウントを確かめる')
    })
  })
})
