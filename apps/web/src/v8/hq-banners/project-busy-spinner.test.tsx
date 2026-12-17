// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const presets = vi.hoisted(() => vi.fn())
const getProject = vi.hoisted(() => vi.fn())
const updateProject = vi.hoisted(() => vi.fn())
const duplicateProject = vi.hoisted(() => vi.fn())
const listAccounts = vi.hoisted(() => vi.fn())
const getAiFeatures = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())

vi.mock('@/contexts/account-context', async original => ({
  ...(await original<typeof import('@/contexts/account-context')>()),
  useAccount: () => ({ setSelectedAccountId: vi.fn() }),
}))
vi.mock('@/lib/api/helpers/gap3', async (importOriginal: () => Promise<typeof import('@/lib/api/helpers/gap3')>) => ({
  ...(await importOriginal()),
  accountAiFeaturesApi: { get: getAiFeatures },
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      hqBanners: {
        ...actual.api.hqBanners,
        presets,
        usage: vi.fn(async () => ({ success: false })),
        projects: {
          ...actual.api.hqBanners.projects,
          get: getProject,
          update: updateProject,
          duplicate: duplicateProject,
          list: vi.fn(async () => ({ success: true, data: [] })),
        },
      },
      lineAccountFolders: { ...actual.api.lineAccountFolders, list: vi.fn(async () => ({ success: true, data: [] })) },
      lineAccounts: { ...actual.api.lineAccounts, list: listAccounts },
    },
  }
})
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams('id=p1'),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useTenantWideAccess: () => true, useStaffRole: () => 'owner' }
})

import HqBannerProjectV8 from './project'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const PRESET = {
  key: 'line_rich_message',
  group: 'line',
  label: 'リッチメッセージ',
  note: '',
  aspectRatio: '1:1',
  apiSize: '1024x1024',
  targetWidth: 1040,
  targetHeight: 1040,
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  presets.mockResolvedValue({
    success: true,
    data: {
      presets: [PRESET],
      maxCount: 4,
      engineReady: true,
      usage: { month: { used: 10, limit: 150, remaining: 140 }, today: { used: 1 }, paused: false, pausedReason: null },
    },
  })
  getProject.mockResolvedValue({
    success: true,
    data: {
      project: {
        id: 'p1',
        name: '秋のキャンペーン',
        description: '一斉配信の上の写真',
        isFavorite: false,
        archivedAt: null,
        imageCount: 0,
        runningCount: 0,
        createdBy: null,
        createdAt: '2026-09-01T09:00:00+09:00',
        updatedAt: '2026-09-30T10:00:00+09:00',
      },
      images: [],
      generations: [],
    },
  })
  listAccounts.mockResolvedValue({ success: true, data: [{ id: 'ai1', name: '本店', isActive: true, archivedAt: null, folderId: null }] })
  getAiFeatures.mockResolvedValue({ success: true, data: { items: [{ feature: 'banner', enabled: true }] } })
  updateProject.mockReset()
  duplicateProject.mockReset()
})

afterEach(cleanup)

describe('バナー生成プロジェクト詳細の上部操作ボタン処理中スピナーと連動防止', () => {
  it('「お気に入り」を押すと「お気に入り」だけスピナーが出て、隣の「複製」は連動して回らず、失敗時に元へ戻る', async () => {
    const hold = deferred<never>()
    updateProject.mockReturnValueOnce(hold.promise)

    render(<HqBannerProjectV8 />)
    const favBtn = await screen.findByRole('button', { name: 'お気に入り' })
    const dupBtn = screen.getByRole('button', { name: '複製' })

    fireEvent.click(favBtn)
    fireEvent.click(favBtn)

    expect(updateProject).toHaveBeenCalledTimes(1)
    expect(favBtn.getAttribute('aria-busy')).toBe('true')
    expect(favBtn.textContent).toContain('処理中…')

    // 隣の「複製」ボタンが連動してスピナー回転してはいけない
    expect((dupBtn as HTMLButtonElement).disabled).toBe(true)
    expect(dupBtn.getAttribute('aria-busy')).toBeNull()
    expect(dupBtn.textContent).toContain('複製')
    expect(dupBtn.textContent).not.toContain('処理中…')

    await act(async () => {
      hold.reject(new Error('通信失敗'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(favBtn.getAttribute('aria-busy')).toBeNull()
      expect((favBtn as HTMLButtonElement).disabled).toBe(false)
      expect(favBtn.textContent).toContain('お気に入り')
    })
  })
})
