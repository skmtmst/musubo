// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listRecipes: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      recipes: { ...actual.api.recipes, list: mocks.listRecipes },
    },
  }
})

import { ApiError } from '@/lib/api'
import RecipesPage from './page'

beforeEach(() => {
  mocks.listRecipes.mockReset()
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('レシピ一覧の読み込み失敗', () => {
  it('取得失敗では読み直し口を出し、押すと一覧を取り直して表示する', async () => {
    mocks.listRecipes
      .mockRejectedValueOnce(new ApiError(500, 'server down'))
      .mockResolvedValueOnce({
        success: true,
        data: [
          {
            id: 'r1',
            name: '初回お礼レシピ',
            purpose: '初回登録のお礼を送る',
            creates: 'シナリオ1件',
            requiredFeatures: [],
            missingFeatures: [],
            cloneCount: 3,
            items: [],
            version: 1,
          },
        ],
      })

    render(React.createElement(RecipesPage))
    const retry = await screen.findByRole('button', { name: /もう一度読み込む|再読み込み/ })
    fireEvent.click(retry)
    await waitFor(() => expect(mocks.listRecipes).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('初回お礼レシピ')).toBeTruthy()
  })

  it('403では権限の案内へ切り替えて表示する', async () => {
    mocks.listRecipes.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(React.createElement(RecipesPage))
    expect((await screen.findAllByText(/権限がありません/)).length).toBeGreaterThan(0)
  })

  it('429では混雑の案内を出す', async () => {
    mocks.listRecipes.mockRejectedValueOnce(new ApiError(429, 'too many requests', undefined, undefined, 20))
    render(React.createElement(RecipesPage))
    expect(await screen.findByText(/混み合っています|しばらく/)).toBeTruthy()
  })
})
