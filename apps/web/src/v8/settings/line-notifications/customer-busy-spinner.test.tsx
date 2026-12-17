// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const accountState = vi.hoisted(() => ({
  processInit: (process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'),
  id: 'account-a',
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/line-notifications',
}))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children) }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: accountState.id, selectedAccount: { id: accountState.id, name: '本店' } }),
}))
vi.mock('@/components/shell/page-chrome', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/shell/page-chrome')>()
  return { ...actual, usePageTitle: () => undefined, usePageCrumbs: () => undefined }
})
vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return { ...actual, useStaffRole: () => 'owner' }
})

import Screen from './screen'

afterEach(() => {
  accountState.id = 'account-a'
  cleanup()
  vi.unstubAllGlobals()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

describe('設定・顧客向けLINE通知編集の処理中スピナーと非連動・二度押し防止', () => {
  it('編集画面で「下書きを保存する」を押すとそのボタンだけスピナーが出て、上の「顧客へのお知らせを公開」「テスト受信者に送る」は連動して回らず、失敗時に戻る', async () => {
    const holdSave = deferred<Response>()
    let saveCalls = 0
    const setting = {
      eventType: 'ec.order.confirmed',
      label: '注文確定',
      isEnabled: true,
      title: '注文確定のお知らせ',
      introText: 'ありがとうございます',
      outroText: '',
      category: 'order',
      buttonLabel: '',
      buttonUrl: '',
      imageUrl: '',
      displayOrder: 1,
      fixedFields: [],
      fixedPreview: '',
      updatedAt: '2026-10-01T00:00:00Z',
    }
    const definition = {
      id: 'def-1',
      lineAccountId: 'account-a',
      key: 'order',
      name: '注文確定',
      category: 'order',
      sourceEventType: 'ec.order.confirmed',
      status: 'published',
      draft: { title: '注文確定のお知らせ' },
      currentVersionId: 'ver-1',
      currentVersionNumber: 1,
      transactionalOnly: true,
      version: 1,
      updatedAt: '2026-10-01T00:00:00Z',
    }

    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'lh_csrf' ? 'fixture-csrf' : null),
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (init?.method && init.method !== 'GET') {
        saveCalls += 1
        return holdSave.promise
      }
      if (url.pathname === '/api/ec-commerce/settings') return json({ success: true, data: [setting] })
      if (url.pathname === '/api/line-notifications/customer-definitions') return json({ success: true, data: [definition] })
      if (url.pathname === '/api/ec-commerce/overview') return json({ success: true, data: { total: 0, processed: 0, identityPending: 0, failed: 0, skipped: 0, last24h: 0, lastReceivedAt: null, byType: [], subscriptions: 0 } })
      if (url.pathname.includes('/operator-rules')) return json({ success: true, data: { items: [], summary: { total: 0, published: 0, stopped: 0, missingRecipients: 0, recipients: 0, acceptedToday: 0, excludedToday: 0 } } })
      return json({ success: true, data: [] })
    })

    render(<Screen />)
    const openRow = await screen.findByRole('button', { name: '注文が確定したときの内容を編集' })
    fireEvent.click(openRow)

    const titleField = await screen.findByLabelText(/通知の見出し/)
    fireEvent.change(titleField, { target: { value: '注文確定のお知らせ（改）' } })

    const saveButton = await screen.findByRole('button', { name: '下書きを保存する' })
    const publishButton = screen.getByRole('button', { name: '顧客へのお知らせを公開' })
    const testButton = screen.getByRole('button', { name: 'テスト受信者に送る' })

    fireEvent.click(saveButton)
    fireEvent.click(saveButton)

    await waitFor(() => expect(saveButton.getAttribute('aria-busy')).toBe('true'))
    expect(publishButton.getAttribute('aria-busy')).toBeNull()
    expect(testButton.getAttribute('aria-busy')).toBeNull()
    expect(saveCalls).toBe(1)

    await act(async () => {
      holdSave.resolve(json({ success: false, error: '保存失敗' }, 500))
      await Promise.resolve()
    })

    await waitFor(() => expect(saveButton.getAttribute('aria-busy')).toBeNull())
    expect((saveButton as HTMLButtonElement).disabled).toBe(false)
  })

  it('下書き保存の通信中に店を切り替えて元の店へ戻しても通信完了まで同じお知らせへ二重保存しない', async () => {
    const holdSave = deferred<Response>()
    let saveCalls = 0
    const setting = {
      eventType: 'ec.order.confirmed',
      label: '注文確定',
      isEnabled: true,
      title: '注文確定のお知らせ',
      introText: 'ありがとうございます',
      outroText: '',
      category: 'order',
      buttonLabel: '',
      buttonUrl: '',
      imageUrl: '',
      displayOrder: 1,
      fixedFields: [],
      fixedPreview: '',
      updatedAt: '2026-10-01T00:00:00Z',
    }
    const definition = {
      id: 'def-1',
      lineAccountId: 'account-a',
      key: 'order',
      name: '注文確定',
      category: 'order',
      sourceEventType: 'ec.order.confirmed',
      status: 'published',
      draft: { title: '注文確定のお知らせ' },
      currentVersionId: 'ver-1',
      currentVersionNumber: 1,
      transactionalOnly: true,
      version: 1,
      updatedAt: '2026-10-01T00:00:00Z',
    }

    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'lh_csrf' ? 'fixture-csrf' : null),
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (init?.method && init.method !== 'GET') {
        saveCalls += 1
        return holdSave.promise
      }
      if (url.pathname === '/api/ec-commerce/settings') return json({ success: true, data: [setting] })
      if (url.pathname === '/api/line-notifications/customer-definitions') return json({ success: true, data: [definition] })
      if (url.pathname === '/api/ec-commerce/overview') return json({ success: true, data: { total: 0, processed: 0, identityPending: 0, failed: 0, skipped: 0, last24h: 0, lastReceivedAt: null, byType: [], subscriptions: 0 } })
      if (url.pathname.includes('/operator-rules')) return json({ success: true, data: { items: [], summary: { total: 0, published: 0, stopped: 0, missingRecipients: 0, recipients: 0, acceptedToday: 0, excludedToday: 0 } } })
      return json({ success: true, data: [] })
    })

    const view = render(<Screen />)
    fireEvent.click(await screen.findByRole('button', { name: '注文が確定したときの内容を編集' }))
    fireEvent.change(await screen.findByLabelText(/通知の見出し/), { target: { value: '注文確定のお知らせ（改1）' } })
    fireEvent.click(await screen.findByRole('button', { name: '下書きを保存する' }))
    await waitFor(() => expect(saveCalls).toBe(1))

    accountState.id = 'account-b'
    view.rerender(<Screen />)
    accountState.id = 'account-a'
    view.rerender(<Screen />)

    const titleFieldAfter = await screen.findByLabelText(/通知の見出し/)
    fireEvent.change(titleFieldAfter, { target: { value: '注文確定のお知らせ（改2）' } })
    fireEvent.click(await screen.findByRole('button', { name: '下書きを保存する' }))
    expect(saveCalls).toBe(1)

    await act(async () => {
      holdSave.resolve(json({ success: true, data: definition }))
      await Promise.resolve()
    })
  })
})
