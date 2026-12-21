// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  presets: vi.fn(),
  stats: vi.fn(),
  projectsList: vi.fn(),
  projectsCreate: vi.fn(),
  imagesList: vi.fn(),
  imagesDeliver: vi.fn(),
  imagesRemove: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/banners',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: async () => ({ success: true, data: [{ id: 'acc-1', name: '店舗A' }] }) },
      lineAccountFolders: { ...actual.api.lineAccountFolders, list: async () => ({ success: true, data: { folders: [] } }) },
      hqBanners: {
        ...actual.api.hqBanners,
        presets: mocks.presets,
        stats: mocks.stats,
        projects: {
          ...actual.api.hqBanners.projects,
          list: mocks.projectsList,
          create: mocks.projectsCreate,
        },
        images: {
          ...actual.api.hqBanners.images,
          list: mocks.imagesList,
          deliver: mocks.imagesDeliver,
          remove: mocks.imagesRemove,
        },
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import { bannerFailureMessage } from '@/v8/hq-banners/words'
import HqBannersListV8 from '@/v8/hq-banners/list'

const FORBIDDEN_GUIDANCE = 'この操作の権限がありません。オーナーか管理者に頼んでください。'

beforeEach(() => {
  mocks.presets.mockResolvedValue({ success: true, data: [] })
  mocks.stats.mockResolvedValue({ success: true, data: { monthCount: 0, monthLimit: 100, projectCount: 0 } })
  mocks.projectsList.mockResolvedValue({ success: true, data: [] })
  mocks.imagesList.mockResolvedValue({ success: true, data: [] })
  mocks.projectsCreate.mockReset()
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('バナー作成・操作失敗の状態別再試行案内', () => {
  it('権限不足や通信失敗・内部エラーを共通の状態別案内へ変換し、生エラーを露出しない', () => {
    expect(bannerFailureMessage(new ApiError(403, 'Forbidden'), 'プロジェクトの作成')).toBe(FORBIDDEN_GUIDANCE)
    expect(bannerFailureMessage(new ApiError(403, 'Forbidden'), 'アカウントへの配布')).toBe(FORBIDDEN_GUIDANCE)
    expect(bannerFailureMessage(new ApiError(403, 'Forbidden'), '一覧からの削除')).toBe(FORBIDDEN_GUIDANCE)

    const serverErr = bannerFailureMessage(new ApiError(500, 'D1_ERROR internal leak'), 'プロジェクトの作成')
    expect(serverErr).not.toContain('D1_ERROR')
    expect(serverErr).toContain('プロジェクトの作成')
  })

  it('プロジェクト作成の失敗時にダイアログを開いたまま状態別案内を出し、生エラーを出さない', async () => {
    mocks.projectsCreate.mockRejectedValueOnce(new ApiError(403, 'Forbidden'))
    render(React.createElement(HqBannersListV8))
    const openBtn = await screen.findByRole('button', { name: /新しいプロジェクト|プロジェクトを作る/ })
    fireEvent.click(openBtn)

    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/プロジェクト名/), { target: { value: '春セールバナー' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '作って開く' }))

    await waitFor(() => expect(mocks.projectsCreate).toHaveBeenCalledTimes(1))
    expect(await within(dialog).findByText(FORBIDDEN_GUIDANCE)).toBeTruthy()
    expect(dialog.textContent).not.toContain('D1_ERROR')
  })
})
