// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatShortStamp, reviewReceivedAt } from '@/v8/restaurant/google/format'

const fixture = vi.hoisted(() => ({
  listReviews: vi.fn(),
  review: vi.fn(),
  generateDraft: vi.fn(),
  syncReviews: vi.fn(),
  saveDraft: vi.fn(),
  publishReply: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/v8/restaurant/google/use-google-permission', () => ({
  useGooglePermission: () => ({ allowed: true, lockedReason: undefined }),
}))
vi.mock('@/lib/restaurant-google-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-google-api')>()
  return {
    ...actual,
    restaurantGoogleApi: {
      ...actual.restaurantGoogleApi,
      listReviews: fixture.listReviews,
      review: fixture.review,
      generateDraft: fixture.generateDraft,
      syncReviews: fixture.syncReviews,
      saveDraft: fixture.saveDraft,
      publishReply: fixture.publishReply,
    },
  }
})

import { ReviewDraft, ReviewsBoard } from '@/v8/restaurant/google/reviews'

const editedReview = {
  id: 'rev-1',
  googleReviewId: 'g-rev-1',
  reviewerName: '来店客A',
  starRating: 5,
  comment: '料理がおいしかったです',
  createTime: '2023-11-11T02:08:00Z',
  updateTime: '2026-09-20T05:30:00Z',
  replyStatus: 'unreplied' as const,
  replyComment: null,
  replyUpdateTime: null,
  replyDraft: '',
  replyDraftAiGenerated: false,
  replyDraftUpdatedAt: null,
  version: 1,
}

const connectionData = {
  connection: {
    status: 'connected',
    locationTitle: '銀座本店',
    lastSyncedAt: '2026-09-20T06:00:00Z',
    averageRating: 4.8,
    totalReviewCount: 1,
  },
  summary: { syncStale: false },
  aiAvailable: true,
  permissions: { canEdit: true, canPublishReply: true },
} as never

beforeEach(() => {
  fixture.listReviews.mockResolvedValue({
    reviews: [editedReview],
    total: 1,
    page: 1,
    perPage: 20,
    counts: { all: 1, unreplied: 1, draft: 0, attention: 0 },
  })
  fixture.review.mockResolvedValue({ review: editedReview })
  fixture.generateDraft.mockResolvedValue({
    draft: 'ご来店ありがとうございます。',
    version: 2,
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('口コミの受信日時', () => {
  it('編集された口コミは編集後の日時を出す', () => {
    expect(reviewReceivedAt({ createTime: '2023-11-11T02:08:00Z', updateTime: '2026-09-20T05:30:00Z' })).toBe('2026-09-20T05:30:00Z')
  })

  it('編集されていない口コミは投稿日時のままにする', () => {
    expect(reviewReceivedAt({ createTime: '2023-11-11T02:08:00Z', updateTime: '2023-11-11T02:08:00Z' })).toBe('2023-11-11T02:08:00Z')
  })

  it('片方が無い・壊れているときも残っている方を出す', () => {
    expect(reviewReceivedAt({ createTime: '2023-11-11T02:08:00Z', updateTime: null })).toBe('2023-11-11T02:08:00Z')
    expect(reviewReceivedAt({ createTime: null, updateTime: '2026-09-20T05:30:00Z' })).toBe('2026-09-20T05:30:00Z')
    expect(reviewReceivedAt({ createTime: '2023-11-11T02:08:00Z', updateTime: 'こわれた値' })).toBe('2023-11-11T02:08:00Z')
    expect(reviewReceivedAt({ createTime: null, updateTime: null })).toBeNull()
  })

  it('一覧と下書き画面では編集後の受信日時を表示し、投稿日時のまま出さない', async () => {
    const go = vi.fn()
    const expectedStamp = formatShortStamp(editedReview.updateTime)
    const oldStamp = formatShortStamp(editedReview.createTime)

    render(React.createElement(ReviewsBoard, { accountId: 'account-1', data: connectionData, go, onSynced: vi.fn() }))
    expect(await screen.findByText(expectedStamp)).toBeTruthy()
    expect(document.body.textContent).not.toContain(oldStamp)
    cleanup()

    render(React.createElement(ReviewDraft, { accountId: 'account-1', reviewId: 'rev-1', data: connectionData, go, onPublished: vi.fn() }))
    expect(await screen.findByText(new RegExp(expectedStamp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeTruthy()
    expect(document.body.textContent).not.toContain(oldStamp)
  })
})

describe('AIで下書きを作るボタン', () => {
  it('押すだけで2引数呼び出しを行い、長さや調子を選ばせるボタンを持たない', async () => {
    const go = vi.fn()
    render(React.createElement(ReviewDraft, {
      accountId: 'account-1',
      reviewId: 'rev-1',
      data: connectionData,
      go,
      onPublished: vi.fn(),
    }))
    const btn = await screen.findByRole('button', { name: /AIで下書きを作る/ })
    for (const gone of ['短くする', '丁寧にする']) {
      expect(document.body.textContent).not.toContain(gone)
    }
    fireEvent.click(btn)
    await waitFor(() => expect(fixture.generateDraft).toHaveBeenCalledWith('account-1', 'rev-1'))
  })
})
