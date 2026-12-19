// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/nen-members',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '本店' }], loading: false }),
}))

import { flushListUrlState } from '@/components/shared/list-url-state'
import PhotoReviewV8 from './review'
import { DetailV8 } from './review-detail'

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

const thisMonth = new Date().toISOString()

function makePhoto(id: string, petName: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    pet_name: petName,
    pet_call_name: `${petName}ちゃん`,
    pet_gender: 'female',
    owner_name: '見本太郎',
    customer_id: '10234',
    caption: '散歩のあと',
    status,
    created_at: '2026-09-30T01:00:00.000Z',
    review_version: 1,
    latest_risk_flag: 'safe',
    publication_consent_at: '2026-09-01T00:00:00.000Z',
    publication_withdrawn_at: null,
    review_notification_status: 'sent',
    ...(status === 'pending' ? {} : { reviewed_at: thisMonth }),
    ...extra,
  }
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/nen-members')
  flushListUrlState()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'lh_csrf' ? 'fixture-csrf' : null),
    setItem: () => undefined,
    removeItem: () => undefined,
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('投稿写真審査の処理中スピナーと連動防止', () => {
  it('採用済み写真で「公式サイトに出す」の通信中に、同じカードの「LINE通知を再送」が連動して回らず、失敗時に元へ戻る', async () => {
    const holdAssets = deferred<Response>()
    let assetCalls = 0
    const adoptedPhotos = [
      makePhoto('ph-adopted-1', 'きなこ', 'adopted', {
        awarded_points: 100,
        point_sync_status: 'synced',
        publication_consent_at: '2026-09-01T00:00:00.000Z',
        review_notification_status: 'failed',
      }),
    ]

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos' && (!init?.method || init.method === 'GET')) return json({ success: true, data: adoptedPhotos })
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 0, reviewedCount: 1, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname === '/api/nen-members/photos/ph-adopted-1' && (!init?.method || init.method === 'GET')) {
        assetCalls += 1
        return holdAssets.promise
      }
      return json({ success: true, data: null })
    })

    render(<PhotoReviewV8 accountId="account-a" />)
    const adoptedTab = await screen.findByRole('tab', { name: '採用 1' })
    fireEvent.click(adoptedTab)

    const publishButton = await screen.findByRole('button', { name: /公式サイトに出す/ })
    const resendButton = screen.getByRole('button', { name: /LINE通知を再送/ })

    fireEvent.click(publishButton)
    fireEvent.click(publishButton)

    await waitFor(() => expect(publishButton.getAttribute('aria-busy')).toBe('true'))
    expect(resendButton.getAttribute('aria-busy')).toBeNull()
    expect(assetCalls).toBe(1)

    await act(async () => {
      holdAssets.resolve(json({ success: false, error: '読み込みに失敗しました' }, 500))
      await Promise.resolve()
    })

    await waitFor(() => expect(publishButton.getAttribute('aria-busy')).toBeNull())
    expect(resendButton.getAttribute('aria-busy')).toBeNull()
  })

  it('審査待ちの見送り確認窓で「見送る」送信中に、背面カードの「採用する」が連動して回らない', async () => {
    const holdReview = deferred<Response>()
    let reviewCalls = 0
    const pendingPhotos = [makePhoto('ph-1', 'こむぎ', 'pending')]

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos' && (!init?.method || init.method === 'GET')) return json({ success: true, data: pendingPhotos })
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 1, reviewedCount: 0, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname === '/api/nen-members/photos/ph-1/review') {
        reviewCalls += 1
        return holdReview.promise
      }
      return json({ success: true, data: null })
    })

    render(<PhotoReviewV8 accountId="account-a" />)
    const cardRejectButton = await screen.findByRole('button', { name: /の写真を見送る/ })
    const cardApproveButton = screen.getByRole('button', { name: /の写真を採用する/ })

    fireEvent.click(cardRejectButton)
    const dialog = await screen.findByRole('alertdialog')
    const reasonRadio = within(dialog).getAllByRole('radio')[0]
    fireEvent.click(reasonRadio)

    const confirmButton = within(dialog).getByRole('button', { name: '見送る' })
    fireEvent.click(confirmButton)
    fireEvent.click(confirmButton)

    await waitFor(() => expect(confirmButton.getAttribute('aria-busy')).toBe('true'))
    expect(cardApproveButton.getAttribute('aria-busy')).toBeNull()
    expect(reviewCalls).toBe(1)

    await act(async () => {
      holdReview.resolve(json({ success: false, error: '失敗' }, 500))
      await Promise.resolve()
    })
    await waitFor(() => expect(confirmButton.getAttribute('aria-busy')).toBeNull())
  })

  it('公式サイト掲載一覧で掲載順の読込通信中にアカウントを切り替えると古い busyId が残らず新しい店ですぐ操作できる', async () => {
    window.innerWidth = 1440
    window.history.replaceState(null, '', '/nen-members?tab=publications')
    const holdOrder = deferred<Response>()
    let orderCalls = 0
    const pubPayload = {
      items: [
        { id: 'pub-1', pet_name: 'こむぎ', owner_name: '見本太郎', version: 1, placements: [{ placement_type: 'site', active: 1 }] },
      ],
      pendingWithdrawals: [],
      withdrawnItems: [],
      summary: { publishedCount: 1, topPhoto30Days: null },
    }

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos' && (!init?.method || init.method === 'GET')) return json({ success: true, data: [] })
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 0, reviewedCount: 0, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname === '/api/nen-members/photos/publications') return json({ success: true, data: pubPayload })
      if (url.pathname === '/api/nen-members/photos/publications/order') {
        orderCalls += 1
        if (orderCalls === 1) return holdOrder.promise
        return json({ success: true, data: { items: pubPayload.items } })
      }
      return json({ success: true, data: null })
    })

    const view = render(<PhotoReviewV8 accountId="account-a" />)
    fireEvent.click(await screen.findByRole('tab', { name: '公式サイト掲載' }))

    const maybeToggle = screen.queryByRole('button', { name: /出すときの決めごと/ })
    if (maybeToggle && maybeToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(maybeToggle)
    const orderButton = await screen.findByRole('button', { name: '並び順を変更する' })
    fireEvent.click(orderButton)
    await waitFor(() => expect(orderCalls).toBe(1))
    await waitFor(() => expect(orderButton.getAttribute('aria-busy')).toBe('true'))

    view.rerender(<PhotoReviewV8 accountId="account-b" />)
    const pubTabAfter = await screen.findByRole('tab', { name: '公式サイト掲載' })
    if (pubTabAfter.getAttribute('aria-selected') !== 'true') fireEvent.click(pubTabAfter)

    await act(async () => {
      holdOrder.resolve(json({ success: true, data: { items: pubPayload.items } }))
      await Promise.resolve()
    })

    const maybeToggleAfter = screen.queryByRole('button', { name: /出すときの決めごと/ })
    if (maybeToggleAfter && maybeToggleAfter.getAttribute('aria-expanded') === 'false') fireEvent.click(maybeToggleAfter)
    const nextOrderButton = await screen.findByRole('button', { name: '並び順を変更する' })
    await waitFor(() => expect(nextOrderButton.getAttribute('aria-busy')).toBeNull())
    expect((nextOrderButton as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(nextOrderButton)
    await waitFor(() => expect(orderCalls).toBe(2))
  })

  it('審査待ちカードの「見送る」通信中に店を切り替えて元の店へ戻しても通信完了まで同じ写真へ二重送信しない', async () => {
    window.innerWidth = 1440
    window.history.replaceState(null, '', '/nen-members?status=pending')
    const holdReview = deferred<Response>()
    let reviewCalls = 0

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos' && (!init?.method || init.method === 'GET')) {
        const acc = url.searchParams.get('accountId')
        return json({ success: true, data: acc === 'account-b' ? [] : [makePhoto('p-1', 'こむぎ', 'pending')] })
      }
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 1, reviewedCount: 0, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname === '/api/nen-members/photos/p-1/review') {
        reviewCalls += 1
        return holdReview.promise
      }
      return json({ success: true, data: null })
    })

    const view = render(<PhotoReviewV8 accountId="account-a" />)
    fireEvent.click(await screen.findByRole('button', { name: /の写真を見送る/ }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getAllByRole('radio')[0])
    fireEvent.click(within(dialog).getByRole('button', { name: '見送る' }))
    await waitFor(() => expect(reviewCalls).toBe(1))

    view.rerender(<PhotoReviewV8 accountId="account-b" />)
    view.rerender(<PhotoReviewV8 accountId="account-a" />)

    fireEvent.click(await screen.findByRole('button', { name: /の写真を見送る/ }))
    const dialog2 = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog2).getAllByRole('radio')[0])
    fireEvent.click(within(dialog2).getByRole('button', { name: '見送る' }))
    expect(reviewCalls).toBe(1)

    await act(async () => {
      holdReview.resolve(json({ success: true, data: { notificationStatus: 'sent' } }))
      await Promise.resolve()
    })
  })

  it('写真詳細で向き保存の通信中に別の写真へ切り替えて元の写真へ戻しても通信完了まで同じ写真へ二重送信しない', async () => {
    const holdRotation = deferred<Response>()
    let rotationCalls = 0
    const p1 = makePhoto('p-1', 'こむぎ', 'pending')
    const p2 = makePhoto('p-2', 'きなこ', 'pending')

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/nen-members/photos/p-1' && (!init?.method || init.method === 'GET')) return json({ success: true, data: p1 })
      if (url.pathname === '/api/nen-members/photos/p-2' && (!init?.method || init.method === 'GET')) return json({ success: true, data: p2 })
      if (url.pathname === '/api/nen-members/photos/p-1/rotation') {
        rotationCalls += 1
        return holdRotation.promise
      }
      return json({ success: true, data: null })
    })

    const view = render(
      <DetailV8
        accountId="account-a"
        photos={[p1, p2]}
        initialPhotoId="p-1"
        canEdit
        onPhotoChange={vi.fn()}
        onReject={vi.fn()}
        onBack={vi.fn()}
        onReload={vi.fn()}
      />,
    )
    await screen.findAllByText(/こむぎ/)
    fireEvent.click(await screen.findByRole('button', { name: '回す' }))
    fireEvent.click(await screen.findByRole('button', { name: '向きを保存する' }))
    await waitFor(() => expect(rotationCalls).toBe(1))

    view.rerender(
      <DetailV8
        accountId="account-a"
        photos={[p1, p2]}
        initialPhotoId="p-2"
        canEdit
        onPhotoChange={vi.fn()}
        onReject={vi.fn()}
        onBack={vi.fn()}
        onReload={vi.fn()}
      />,
    )
    await screen.findAllByText(/きなこ/)
    expect(screen.queryByRole('button', { name: '保存中…' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: '回す' }))
    expect((await screen.findByRole('button', { name: '向きを保存する' }) as HTMLButtonElement).disabled).toBe(false)

    view.rerender(
      <DetailV8
        accountId="account-a"
        photos={[p1, p2]}
        initialPhotoId="p-1"
        canEdit
        onPhotoChange={vi.fn()}
        onReject={vi.fn()}
        onBack={vi.fn()}
        onReload={vi.fn()}
      />,
    )
    await screen.findAllByText(/こむぎ/)
    fireEvent.click(await screen.findByRole('button', { name: '回す' }))
    fireEvent.click(await screen.findByRole('button', { name: '向きを保存する' }))
    expect(rotationCalls).toBe(1)

    await act(async () => {
      holdRotation.resolve(json({ success: true, data: { reviewVersion: 2 } }))
      await Promise.resolve()
    })
  })

  it('写真審査画面で詳細表示から向き保存の通信中に一覧へ戻って同じ詳細を開き直しても通信完了まで二重保存しない', async () => {
    window.innerWidth = 1440
    window.history.replaceState(null, '', '/nen-members?status=pending')
    const holdRotation = deferred<Response>()
    let rotationCalls = 0
    const p1 = makePhoto('p-1', 'こむぎ', 'pending')

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos' && (!init?.method || init.method === 'GET')) return json({ success: true, data: [p1] })
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 1, reviewedCount: 0, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname === '/api/nen-members/photos/p-1' && (!init?.method || init.method === 'GET')) return json({ success: true, data: p1 })
      if (url.pathname === '/api/nen-members/photos/p-1/rotation') {
        rotationCalls += 1
        return holdRotation.promise
      }
      return json({ success: true, data: null })
    })

    render(<PhotoReviewV8 accountId="account-a" />)
    fireEvent.click(await screen.findByRole('button', { name: /1枚ずつ/ }))
    await screen.findByRole('button', { name: '回す' })
    fireEvent.click(screen.getByRole('button', { name: '回す' }))
    fireEvent.click(await screen.findByRole('button', { name: '向きを保存する' }))
    await waitFor(() => expect(rotationCalls).toBe(1))

    fireEvent.click(screen.getByRole('tab', { name: /審査待ち/ }))
    fireEvent.click(await screen.findByRole('button', { name: /1枚ずつ/ }))
    await screen.findByRole('button', { name: '回す' })
    fireEvent.click(screen.getByRole('button', { name: '回す' }))
    fireEvent.click(await screen.findByRole('button', { name: '向きを保存する' }))
    expect(rotationCalls).toBe(1)

    await act(async () => {
      holdRotation.resolve(json({ success: true, data: { reviewVersion: 2 } }))
      await Promise.resolve()
    })
  })
})
