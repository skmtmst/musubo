// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    accountId: 'account-a',
  }
})

vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/nen-members',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: fx.accountId, name: '本店' }], loading: false }),
}))

import { flushListUrlState } from '@/components/shared/list-url-state'
import PhotoReviewsPage from '@/app/nen-members/page'
import PhotoSafetyQueue from './safety-queue'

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

beforeEach(() => {
  fx.accountId = 'account-a'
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

describe('投稿審査（PhotoReviewsPage / PhotoSafetyQueue / PhotoPolicyHistoryV8）の親アンマウント境界をまたぐロック保持', () => {
  it('実際のルート入口 PhotoReviewsPage（key=selectedAccountId）で審査送信中に店A→店B→店Aと切り替えて再マウントされても review API を2回呼ばない', async () => {
    const holdReview = deferred<Response>()
    let reviewCalls = 0
    const pendingPhoto = {
      id: 'ph-1',
      pet_name: 'こむぎ',
      pet_call_name: 'こむぎちゃん',
      pet_gender: 'female',
      owner_name: '見本太郎',
      customer_id: '10234',
      caption: '散歩のあと',
      status: 'pending',
      created_at: '2026-09-30T01:00:00.000Z',
      review_version: 1,
      latest_risk_flag: 'safe',
      publication_consent_at: '2026-09-01T00:00:00.000Z',
      publication_withdrawn_at: null,
      review_notification_status: 'sent',
    }

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos' && (!init?.method || init.method === 'GET')) return json({ success: true, data: [pendingPhoto] })
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 1, reviewedCount: 0, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname === '/api/nen-members/photos/ph-1/review') {
        reviewCalls += 1
        return holdReview.promise
      }
      return json({ success: true, data: null })
    })

    const view = render(<PhotoReviewsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /の写真を採用する/ }))
    await waitFor(() => expect(reviewCalls).toBe(1))

    fx.accountId = 'account-b'
    view.rerender(<PhotoReviewsPage />)
    fx.accountId = 'account-a'
    view.rerender(<PhotoReviewsPage />)

    fireEvent.click(await screen.findByRole('button', { name: /の写真を採用する/ }))
    expect(reviewCalls).toBe(1)

    await act(async () => {
      holdReview.resolve(json({ success: true, data: {} }))
      await Promise.resolve()
    })
  })

  it('実際のルート入口 PhotoReviewsPage で報酬ポリシー版の追加保存中に店A→店B→店Aと切り替えても版作成 API を2回呼ばない', async () => {
    const holdPolicy = deferred<Response>()
    let policyCalls = 0

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos' && (!init?.method || init.method === 'GET')) return json({ success: true, data: [] })
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 0, reviewedCount: 0, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname === '/api/nen-members/photo-reward-policy/versions') {
        if (init?.method === 'POST') {
          policyCalls += 1
          return holdPolicy.promise
        }
        return json({ success: true, data: [{ versionNumber: 1, points: 100, publicationPoints: 50, status: 'in_use', summary: '現行', effectiveFrom: null, createdAt: '2026-09-01T00:00:00Z' }] })
      }
      return json({ success: true, data: null })
    })

    const view = render(<PhotoReviewsPage />)
    fireEvent.click(await screen.findByRole('button', { name: '版の履歴を見る' }))
    fireEvent.click(await screen.findByRole('button', { name: '新しい版を作る' }))
    fireEvent.change(await screen.findByLabelText('採用したら（マイル）'), { target: { value: '150' } })
    fireEvent.click(screen.getByRole('button', { name: '版を保存する' }))
    await waitFor(() => expect(policyCalls).toBe(1))

    fx.accountId = 'account-b'
    view.rerender(<PhotoReviewsPage />)
    fx.accountId = 'account-a'
    view.rerender(<PhotoReviewsPage />)

    fireEvent.click(await screen.findByRole('button', { name: '版の履歴を見る' }))
    fireEvent.click(await screen.findByRole('button', { name: '新しい版を作る' }))
    fireEvent.change(await screen.findByLabelText('採用したら（マイル）'), { target: { value: '150' } })
    fireEvent.click(screen.getByRole('button', { name: '版を保存する' }))
    expect(policyCalls).toBe(1)

    await act(async () => {
      holdPolicy.resolve(json({ success: true, data: {} }))
      await Promise.resolve()
    })
  })

  it('PhotoSafetyQueue の早期 return（canDecide=false）を挟んで PhotoSafetyDrawer が再マウントされても安全確認の判断 API を2回呼ばない', async () => {
    const holdDecide = deferred<Response>()
    let decideCalls = 0
    const queueItems = [
      { id: 'ph-safe-1', petName: 'きなこ', status: 'ready', checking: false, scanStatus: 'flagged', createdAt: '2026-09-30T00:00:00Z' },
    ]
    const safetyHistory = {
      status: 'ready',
      revision: 1,
      checking: false,
      scanStatus: 'flagged',
      previewAvailable: false,
      events: [],
    }

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/nen-members/photos/safety') return json({ success: true, data: { items: queueItems } })
      if (url.pathname.endsWith('/safety/history')) return json({ success: true, data: safetyHistory })
      if (url.pathname.endsWith('/safety/decision') && init?.method === 'POST') {
        decideCalls += 1
        return holdDecide.promise
      }
      return json({ success: true, data: null })
    })

    const view = render(<PhotoSafetyQueue accountId="account-a" canDecide />)
    fireEvent.click(await screen.findByRole('button', { name: '確認する' }))
    fireEvent.click(await screen.findByRole('button', { name: '判断する' }))
    fireEvent.click(await screen.findByRole('button', { name: '掲載しない' }))
    const confirmDialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '掲載しない' }))
    await waitFor(() => expect(decideCalls).toBe(1))

    // accountId=null で PhotoSafetyQueue の早期 return（L89）を通り PhotoSafetyDrawer が破棄される
    view.rerender(<PhotoSafetyQueue accountId={null} canDecide />)
    view.rerender(<PhotoSafetyQueue accountId="account-a" canDecide />)

    fireEvent.click(await screen.findByRole('button', { name: '確認する' }))
    fireEvent.click(await screen.findByRole('button', { name: '判断する' }))
    fireEvent.click(await screen.findByRole('button', { name: '掲載しない' }))
    const confirmDialog2 = await screen.findByRole('alertdialog')
    fireEvent.click(within(confirmDialog2).getByRole('button', { name: '掲載しない' }))
    expect(decideCalls).toBe(1)

    await act(async () => {
      holdDecide.resolve(json({ success: true, data: safetyHistory }))
      await Promise.resolve()
    })
  })

  it('実際のルート入口 PhotoReviewsPage の詳細画面でもとの画像保存（downloadOriginal）の通信中に店A→店B→店Aと切り替えても原本発行 API を2回呼ばない', async () => {
    const holdDownload = deferred<Response>()
    let issueCalls = 0
    const pendingPhoto = {
      id: 'ph-1',
      pet_name: 'こむぎ',
      pet_call_name: 'こむぎちゃん',
      pet_gender: 'female',
      owner_name: '見本太郎',
      customer_id: '10234',
      caption: '散歩のあと',
      status: 'pending',
      created_at: '2026-09-30T01:00:00.000Z',
      review_version: 1,
      latest_risk_flag: 'safe',
      publication_consent_at: '2026-09-01T00:00:00.000Z',
      publication_withdrawn_at: null,
      review_notification_status: 'sent',
    }

    window.innerWidth = 1440
    window.history.replaceState(null, '', '/nen-members?view=detail&photo=ph-1')
    flushListUrlState()
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'me', name: 'K', role: 'owner', readOnly: false, email: null } })
      if (url.pathname === '/api/nen-members/photos') return json({ success: true, data: [pendingPhoto] })
      if (url.pathname === '/api/nen-members/photos/ph-1') return json({ success: true, data: pendingPhoto })
      if (url.pathname === '/api/nen-members/photos/ph-1/assets') return json({ success: true, data: { jobs: [] } })
      if (url.pathname === '/api/nen-members/photos/ph-1/derivatives') return json({ success: true, data: { items: [] } })
      if (url.pathname === '/api/nen-members/photos/review-metrics') return json({ success: true, data: { pendingCount: 1, reviewedCount: 0, averageReviewMinutes: null, oldestPendingAt: null, attentionCount: 0 } })
      if (url.pathname.includes('/step-up')) return json({ success: true, data: { token: 'step-1' } })
      if (url.pathname.includes('/original')) {
        issueCalls += 1
        return holdDownload.promise
      }
      return json({ success: true, data: null })
    })

    const view = render(<PhotoReviewsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'もとの画像を保存する' }))
    fireEvent.change(await screen.findByPlaceholderText('6桁のコード'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: '再認証して保存する' }))
    await waitFor(() => expect(issueCalls).toBe(1))

    fx.accountId = 'account-b'
    view.rerender(<PhotoReviewsPage />)
    window.history.replaceState(null, '', '/nen-members?view=detail&photo=ph-1')
    flushListUrlState()
    fx.accountId = 'account-a'
    view.rerender(<PhotoReviewsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'もとの画像を保存する' }))
    fireEvent.change(await screen.findByPlaceholderText('6桁のコード'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: '再認証して保存する' }))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(issueCalls).toBe(1)

    await act(async () => {
      holdDownload.resolve(json({ success: false, error: 'done' }))
      await Promise.resolve()
    })
  })
})
