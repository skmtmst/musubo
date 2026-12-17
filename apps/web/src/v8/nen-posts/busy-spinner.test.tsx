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
})
