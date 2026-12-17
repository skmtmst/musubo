// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@line-crm/shared'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    deleteImpact: vi.fn(),
    update: vi.fn(),
    download: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/contents',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      media: {
        ...actual.api.media,
        contentUrl: (id: string) => `https://example.com/${id}`,
        deleteImpact: (...args: unknown[]) => fx.deleteImpact(...args),
        update: (...args: unknown[]) => fx.update(...args),
        download: (...args: unknown[]) => fx.download(...args),
      },
    },
  }
})

import MediaDetailDialog from './media-detail-dialog'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleItem: MediaItem = {
  id: 'med-1',
  filename: 'banner.png',
  kind: 'image',
  mimeType: 'image/png',
  sizeBytes: 1024,
  folderId: null,
  revision: 1,
  usageExpiresAt: null,
  usageConsentNote: null,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
} as unknown as MediaItem

beforeEach(() => {
  vi.clearAllMocks()
  fx.deleteImpact.mockResolvedValue({
    success: true,
    data: { canDelete: true, references: [], versions: [] },
  })
})

afterEach(() => {
  cleanup()
})

describe('登録メディア詳細のアンマウント時の対象別ロック保持', () => {
  it('メディア詳細で利用期限の保存通信中に一覧へ戻って同じ詳細を開き直しても通信完了まで二重保存しない', async () => {
    const holdUpdate = deferred<{ success: boolean; data: MediaItem }>()
    fx.update.mockReturnValue(holdUpdate.promise)
    const sharedLocks = new Set<string>()

    const view = render(
      <MediaDetailDialog
        item={sampleItem}
        accountId="acc-1"
        folderName="未分類"
        canManage
        onClose={vi.fn()}
        onVersionCreated={vi.fn()}
        inFlightOps={sharedLocks}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /記録する|編集する/ }))
    const noteBox = screen.getByRole('textbox')
    fireEvent.change(noteBox, { target: { value: '本人同意取得済み' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))

    view.unmount()
    render(
      <MediaDetailDialog
        item={sampleItem}
        accountId="acc-1"
        folderName="未分類"
        canManage
        onClose={vi.fn()}
        onVersionCreated={vi.fn()}
        inFlightOps={sharedLocks}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /記録する|編集する/ }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '本人同意取得済み2' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    expect(fx.update).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdate.resolve({ success: true, data: sampleItem })
      await Promise.resolve()
    })
  })

  it('メディア詳細でダウンロード（downloadItem）の通信中に詳細を閉じて同じ詳細を開き直しても通信完了まで download を2回呼ばない', async () => {
    const holdDownload = deferred<Blob>()
    fx.download.mockReturnValue(holdDownload.promise)
    const sharedLocks = new Set<string>()

    const view = render(
      <MediaDetailDialog
        item={sampleItem}
        accountId="acc-1"
        folderName="未分類"
        canManage
        onClose={vi.fn()}
        onVersionCreated={vi.fn()}
        inFlightOps={sharedLocks}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'ダウンロード' }))
    await waitFor(() => expect(fx.download).toHaveBeenCalledTimes(1))

    view.unmount()
    render(
      <MediaDetailDialog
        item={sampleItem}
        accountId="acc-1"
        folderName="未分類"
        canManage
        onClose={vi.fn()}
        onVersionCreated={vi.fn()}
        inFlightOps={sharedLocks}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'ダウンロード' }))
    expect(fx.download).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdDownload.resolve(new Blob(['img'], { type: 'image/png' }))
      await Promise.resolve()
    })
  })
})
