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
    prepareUploads: vi.fn(),
    completeUpload: vi.fn(),
    previewVersion: vi.fn(),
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
vi.mock('./media-direct-upload', async (original) => ({
  ...(await original<typeof import('./media-direct-upload')>()),
  extractMediaMetadata: vi.fn(async () => ({ width: 800, height: 600 })),
  putMediaFile: vi.fn(async () => 'etag-1'),
}))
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
        prepareUploads: (...args: unknown[]) => fx.prepareUploads(...args),
        completeUpload: (...args: unknown[]) => fx.completeUpload(...args),
        previewVersion: (...args: unknown[]) => fx.previewVersion(...args),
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

  it('差し替え内容の確認で寸法が合わないときは言葉を注意にしつつ読み上げは alert で知らせる', async () => {
    fx.prepareUploads.mockResolvedValue({ success: true, data: { sessions: [{ id: 'sess-1', uploadUrl: 'https://upload.test/1', headers: {} }] } })
    fx.completeUpload.mockResolvedValue({ success: true, data: { status: 'verified' } })
    fx.previewVersion.mockResolvedValue({ success: true, data: { canReplace: false, currentVersionNo: 1, blockers: ['incompatible_dimensions'] } })

    const { container } = render(
      <MediaDetailDialog
        item={sampleItem}
        accountId="acc-1"
        folderName="未分類"
        canManage
        onClose={vi.fn()}
        onVersionCreated={vi.fn()}
      />,
    )
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [new File(['png'], 'next.png', { type: 'image/png' })] } })
    fireEvent.click(screen.getByRole('button', { name: '差し替え内容を確認' }))
    const note = await screen.findByText(/現在のメディアと寸法が違うため、このメディアへ追加できません。/)
    expect(note.closest('[data-design-part="notice"]')?.getAttribute('role')).toBe('alert')
    expect(note.textContent).toContain('注意：')
    expect(note.textContent).not.toContain('失敗：')
  })

  it('差し替え内容の確認で追加できるときは成功の案内を note として出す', async () => {
    fx.prepareUploads.mockResolvedValue({ success: true, data: { sessions: [{ id: 'sess-1', uploadUrl: 'https://upload.test/1', headers: {} }] } })
    fx.completeUpload.mockResolvedValue({ success: true, data: { status: 'verified' } })
    fx.previewVersion.mockResolvedValue({ success: true, data: { canReplace: true, currentVersionNo: 1, blockers: [] } })

    const { container } = render(
      <MediaDetailDialog
        item={sampleItem}
        accountId="acc-1"
        folderName="未分類"
        canManage
        onClose={vi.fn()}
        onVersionCreated={vi.fn()}
      />,
    )
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [new File(['png'], 'next.png', { type: 'image/png' })] } })
    fireEvent.click(screen.getByRole('button', { name: '差し替え内容を確認' }))
    const okNote = await screen.findByText(/現在の第1版から第2版へ追加できます。/)
    expect(okNote.closest('[data-design-part="notice"]')?.getAttribute('role')).toBe('note')
    expect(okNote.textContent).not.toContain('注意：')
    expect(okNote.textContent).not.toContain('失敗：')
  })
})
