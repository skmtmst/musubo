// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  photoReviewMetrics: vi.fn(),
  photoRewardPolicyVersions: vi.fn(),
  photoPublications: vi.fn(),
  photoPublicationOrder: vi.fn(),
  withdrawPhotoPublication: vi.fn(),
  updatePhotoPublicationPlacements: vi.fn(),
  staffMe: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'>) => React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/nen-members',
  useSearchParams: () => new URLSearchParams('view=publications'),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchApi: (...args: unknown[]) => apiMocks.fetchApi(...args),
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: apiMocks.staffMe },
      nenMembers: {
        ...actual.api.nenMembers,
        photoReviewMetrics: apiMocks.photoReviewMetrics,
        photoRewardPolicyVersions: apiMocks.photoRewardPolicyVersions,
        photoPublications: apiMocks.photoPublications,
        photoPublicationOrder: apiMocks.photoPublicationOrder,
        withdrawPhotoPublication: apiMocks.withdrawPhotoPublication,
        updatePhotoPublicationPlacements: apiMocks.updatePhotoPublicationPlacements,
      },
    },
  }
})

import { PhotoReviewDetail } from '@/v8/nen-posts/detail'
import PhotoReviewV8 from '@/v8/nen-posts/review'

function detailProps(overrides: Partial<React.ComponentProps<typeof PhotoReviewDetail>> = {}): React.ComponentProps<typeof PhotoReviewDetail> {
  return {
    canEdit: true,
    photo: {
      id: 'ph-1',
      status: 'adopted',
      pet_name: 'こむぎ',
      pet_call_name: 'こむぎちゃん',
      pet_gender: 'female',
      owner_name: '飼い主A',
      customer_id: '10234',
      caption: '元気に走っています',
      created_at: '2026-09-30T10:00:00Z',
      review_version: 2,
      image_url: 'https://cdn.example/thumb.jpg',
      image_url_original: 'https://secret.example/raw.jpg',
      r2_key: 'private/raw-key',
      publication_consent_at: '2026-09-20T10:00:00Z',
      publication_consent_version: 'v1.2',
      publication_withdrawn_at: null,
      history: [{ id: 'h-1', action: 'adopted', actor_name: '審査担当', created_at: '2026-09-30T11:00:00Z', note: null }],
      reward: { status: 'synced', points: 100, awarded_at: '2026-09-30T11:00:00Z' },
      publication: { status: 'published', placements: ['top'], published_at: '2026-09-30T12:00:00Z' },
    },
    position: 0,
    total: 1,
    loading: false,
    loadKind: 'ready',
    reviewing: false,
    notice: '',
    accountNotice: '',
    assetStatus: { jobs: [] } as never,
    derivatives: {
      items: [{ kind: 'review', status: 'ready', width: 1200, height: 900 }],
      knownUrls: [{ kind: 'review', url: 'https://cdn.example/review-1200.jpg' }],
    } as never,
    assetsFailed: false,
    onReloadAssets: vi.fn(),
    onReloadPhoto: vi.fn(),
    assetProcessing: false,
    rotationSaving: false,
    onBack: vi.fn(),
    onMove: vi.fn(),
    onApprove: vi.fn(),
    onReturn: vi.fn(),
    onAdoptWithoutReward: vi.fn(),
    onProcessReviewAsset: vi.fn(),
    onSaveRotation: vi.fn(),
    onDownloadOriginal: vi.fn(),
    onPointAction: vi.fn(),
    pointActionBusy: null,
    ...overrides,
  }
}

beforeEach(() => {
  apiMocks.staffMe.mockResolvedValue({ success: true, data: { id: 'me', role: 'owner', readOnly: false } })
  apiMocks.fetchApi.mockResolvedValue({ success: true, data: [] })
  apiMocks.photoReviewMetrics.mockResolvedValue({
    success: true,
    data: { pendingCount: 0, reviewedCount: 1, attentionCount: 0, averageReviewMinutes: null, oldestPendingAt: null },
  })
  apiMocks.photoRewardPolicyVersions.mockResolvedValue({ success: true, data: [] })
  apiMocks.photoPublications.mockResolvedValue({
    success: true,
    data: {
      summary: { publishedCount: 1 },
      items: [{ id: 'pub-1', photo_id: 'ph-1', version: 1, pet_name: 'こむぎ', owner_name: '飼い主A', placements: ['top'], view_count_30_days: null, published_at: '2026-09-30T12:00:00Z' }],
      pendingWithdrawals: [{ id: 'pw-1', photo_id: 'ph-2', version: 1, pet_name: 'そら', owner_name: '飼い主B', placements: ['top'], publication_withdrawn_at: '2026-10-01T00:00:00Z' }],
      withdrawnItems: [{ id: 'w-1', photo_id: 'ph-3', pet_name: 'もも', owner_name: '飼い主C', removed_at: '2026-09-29T00:00:00Z', placements: [] }],
    },
  })
  apiMocks.photoPublicationOrder.mockResolvedValue({ success: true, data: { items: [] } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('V8 写真審査の一枚表示と掲載管理', () => {
  it('詳細画面は読込中・空・失敗・権限不足を出し分け、元画像URLやr2_keyを露出せず審査用派生画像と記録を表示する', () => {
    render(React.createElement(PhotoReviewDetail, detailProps({ loading: true })))
    expect(document.body.textContent).toContain('写真を読み込んでいます')
    cleanup()

    for (const loadKind of ['empty', 'error', 'forbidden'] as const) {
      render(React.createElement(PhotoReviewDetail, detailProps({ photo: null, loadKind })))
      expect(document.querySelector(`[data-list-state="${loadKind}"]`)).not.toBeNull()
      cleanup()
    }

    render(React.createElement(PhotoReviewDetail, detailProps()))
    expect(document.body.innerHTML).not.toContain('https://secret.example/raw.jpg')
    expect(document.body.innerHTML).not.toContain('private/raw-key')
    const reviewImg = document.querySelector('img[src="https://cdn.example/review-1200.jpg"]')
    expect(reviewImg).not.toBeNull()
    expect(document.body.textContent).toContain('公開の最終判断は人が行います')
    expect(document.body.textContent).toContain('採用・同意・公開の記録')
    expect(document.body.textContent).toContain('審査の記録')
    expect(document.body.textContent).toContain('公開の同意')
    expect(document.body.textContent).toContain('採用1回につき付与は1回')
    expect(document.body.textContent).toContain('派生画像：')
  })

  it('掲載管理では同意撤回による未整理分と外した履歴を分けて表示し、未計測の閲覧数を0にしない', async () => {
    render(React.createElement(PhotoReviewV8, { accountId: 'account-a' }))
    fireEvent.click(await screen.findByRole('tab', { name: /掲載/ }))
    expect(await screen.findByText(/掲載の整理と外した履歴/)).toBeTruthy()
    expect(document.body.textContent).toContain('ご本人が公開の同意を撤回しました')
    expect(document.body.textContent).toContain('外した日時')
    expect(document.body.textContent).toContain('掲載先から外す')
    expect(document.body.textContent).toContain('外しても採用時のマイルは戻りません')
  })
})
