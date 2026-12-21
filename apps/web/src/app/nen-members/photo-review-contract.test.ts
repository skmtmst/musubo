// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewVersionOf } from '@/v8/nen-posts/text'

const apiMocks = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  photoReviewMetrics: vi.fn(),
  photoRewardPolicyVersions: vi.fn(),
  photoPublications: vi.fn(),
  reviewPhoto: vi.fn(),
  bulkReviewPhotos: vi.fn(),
  retryPhotoReviewNotification: vi.fn(),
  withdrawPhotoPublication: vi.fn(),
  photoPublicationOrder: vi.fn(),
  photo: vi.fn(),
  photoAssetStatus: vi.fn(),
  photoDerivatives: vi.fn(),
  processPhotoAssets: vi.fn(),
  photoPointRetry: vi.fn(),
  photoPointReconcile: vi.fn(),
  photoOriginalStepUp: vi.fn(),
  issuePhotoOriginalDownload: vi.fn(),
  downloadPhotoOriginal: vi.fn(),
  staffMe: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'>) => React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/nen-members',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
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
        reviewPhoto: apiMocks.reviewPhoto,
        bulkReviewPhotos: apiMocks.bulkReviewPhotos,
        retryPhotoReviewNotification: apiMocks.retryPhotoReviewNotification,
        withdrawPhotoPublication: apiMocks.withdrawPhotoPublication,
        photoPublicationOrder: apiMocks.photoPublicationOrder,
        photo: apiMocks.photo,
        photoAssetStatus: apiMocks.photoAssetStatus,
        photoDerivatives: apiMocks.photoDerivatives,
        processPhotoAssets: apiMocks.processPhotoAssets,
        photoPointRetry: apiMocks.photoPointRetry,
        photoPointReconcile: apiMocks.photoPointReconcile,
        photoOriginalStepUp: apiMocks.photoOriginalStepUp,
        issuePhotoOriginalDownload: apiMocks.issuePhotoOriginalDownload,
        downloadPhotoOriginal: apiMocks.downloadPhotoOriginal,
      },
    },
  }
})

import PhotoReviewV8 from '@/v8/nen-posts/review'
import { PhotoReviewDetail } from '@/v8/nen-posts/detail'

const pendingPhoto = {
  id: 'ph-1',
  status: 'pending',
  pet_name: 'こむぎ',
  pet_call_name: 'こむぎちゃん',
  pet_gender: 'female',
  owner_name: '飼い主A',
  customer_id: '10234',
  caption: 'お散歩の写真',
  created_at: '2026-09-30T10:00:00Z',
  image_url: null,
  image_url_original: 'https://secret.example/original.jpg',
  latest_risk_flag: 'none',
  review_notification_status: 'sent',
  point_sync_status: 'synced',
  publication_consent_at: null,
  publication_withdrawn_at: null,
  review_version: 2,
}

beforeEach(() => {
  apiMocks.staffMe.mockResolvedValue({ success: true, data: { id: 'me', role: 'owner', readOnly: false } })
  apiMocks.fetchApi.mockResolvedValue({ success: true, data: [pendingPhoto] })
  apiMocks.photoReviewMetrics.mockResolvedValue({
    success: true,
    data: { pendingCount: 1, reviewedCount: 0, attentionCount: 0, averageReviewMinutes: null, oldestPendingAt: null, reasonCounts: {} },
  })
  apiMocks.photoRewardPolicyVersions.mockResolvedValue({
    success: true,
    data: [{ versionNumber: 3, policyKey: 'default', points: 100, summary: '', effectiveFrom: null, createdBy: '担当', createdAt: '2026-09-20T10:00:00Z', status: 'in_use' }],
  })
  apiMocks.photoPublications.mockResolvedValue({
    success: true,
    data: { summary: { publishedCount: 0 }, items: [], pendingWithdrawals: [], withdrawnItems: [] },
  })
  apiMocks.photoPublicationOrder.mockResolvedValue({ success: true, data: { items: [] } })
  apiMocks.reviewPhoto.mockResolvedValue({ success: true, data: { notificationStatus: 'sent' } })
  apiMocks.retryPhotoReviewNotification.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('投稿V8の審査・通知再送・詳細アクションの振る舞い', () => {
  it('reviewVersionOf は壊れた版を整数1に倒し、正当な整数は維持する', () => {
    expect(reviewVersionOf({ review_version: 3 })).toBe(3)
    expect(reviewVersionOf({ review_version: -1 })).toBe(1)
    expect(reviewVersionOf({ review_version: 1.5 })).toBe(1)
    expect(reviewVersionOf({ review_version: 'bad' })).toBe(1)
    expect(reviewVersionOf(null)).toBe(1)
  })

  it('アカウント指定で一覧・集計を取得し、自動審査ボタンを出さず、見送り窓で「その他」は補足必須にする', async () => {
    render(React.createElement(PhotoReviewV8, { accountId: 'account-a' }))
    expect(await screen.findByText(/こむぎ/)).toBeTruthy()
    expect(apiMocks.fetchApi).toHaveBeenCalledWith(expect.stringContaining('accountId=account-a'))
    expect(apiMocks.photoReviewMetrics).toHaveBeenCalledWith('account-a')
    expect(document.body.textContent).not.toContain('自動審査を実行')

    fireEvent.click(screen.getByRole('button', { name: /見送る/ }))
    expect(await screen.findByText('この写真を見送りますか？')).toBeTruthy()
    expect(document.body.textContent).toContain('もう一度 送ってもらえるようお願いする')
    expect(document.body.textContent).toContain('この人の次の投稿は、必ず人が見る')
    fireEvent.click(screen.getByLabelText('自分で書く'))
    const submitButtons = screen.getAllByRole('button', { name: '見送る' })
    fireEvent.click(submitButtons[submitButtons.length - 1])
    expect(await within(screen.getByRole('alertdialog')).findByRole('alert')).toBeTruthy()
  })

  it('詳細画面は元画像URLを露出せず、ポイント再送・照合と派生画像再作成の操作を呼び出せる', () => {
    const onPointAction = vi.fn()
    const onProcessReviewAsset = vi.fn()
    render(React.createElement(PhotoReviewDetail, {
      canEdit: true,
      photo: { ...pendingPhoto, status: 'adopted', reward: { state: 'failed_retryable', points: 100 } },
      position: 0,
      total: 1,
      loading: false,
      loadKind: 'ready',
      reviewing: false,
      notice: '',
      accountNotice: '',
      assetStatus: { jobs: [] } as never,
      derivatives: { items: [], knownUrls: [] } as never,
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
      onProcessReviewAsset,
      onSaveRotation: vi.fn(),
      onDownloadOriginal: vi.fn(),
      onPointAction,
      pointActionBusy: null,
    }))

    expect(document.body.innerHTML).not.toContain('https://secret.example/original.jpg')
    fireEvent.click(screen.getByRole('button', { name: /審査用画像を作り直す/ }))
    expect(onProcessReviewAsset).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'マイル手続きをもう一度送る' }))
    expect(onPointAction).toHaveBeenCalledWith('retry')

    fireEvent.click(screen.getByRole('button', { name: 'EC側と照合する' }))
    expect(onPointAction).toHaveBeenCalledWith('reconcile')
  })
})
