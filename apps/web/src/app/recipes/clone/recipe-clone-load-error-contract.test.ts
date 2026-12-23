// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getRecipe: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('id=recipe-1'),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: 'テスト店舗' }, loading: false }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      recipes: { ...actual.api.recipes, get: mocks.getRecipe },
    },
  }
})

import { ApiError } from '@/lib/api'
import RecipeClonePage from './page'

beforeEach(() => {
  mocks.getRecipe.mockReset()
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('レシピ複製の読み込み失敗', () => {
  it('一般の読み込み失敗では画面固有の案内と読み直し口を出し、押すと再取得する', async () => {
    mocks.getRecipe
      .mockRejectedValueOnce(new ApiError(500, 'server down'))
      .mockResolvedValueOnce({
        success: true,
        data: {
          id: 'recipe-1',
          name: '来店お礼セット',
          purpose: '来店後のお礼',
          creates: 'タグ1件',
          missingFeatures: [],
          requiredFeatures: [],
          cloneCount: 0,
          items: [],
          version: 1,
        },
      })

    render(React.createElement(RecipeClonePage))
    expect(await screen.findByText('レシピを読み込めませんでした')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /もう一度読み込む|再読み込み/ }))
    await waitFor(() => expect(mocks.getRecipe).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('レシピを複製する')).toBeTruthy()
  })

  it('403の権限不足では一般の失敗文ではなく権限の案内へ切り替える', async () => {
    mocks.getRecipe.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(React.createElement(RecipeClonePage))
    expect((await screen.findAllByText(/権限がありません/)).length).toBeGreaterThan(0)
    expect(screen.queryByText('レシピを読み込めませんでした')).toBeNull()
  })

  it('429のアクセス集中では待ち時間の案内を出す', async () => {
    mocks.getRecipe.mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, 30))
    render(React.createElement(RecipeClonePage))
    expect(await screen.findByText(/混み合っています|しばらく/)).toBeTruthy()
  })
})
