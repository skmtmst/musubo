// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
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

import RecipesPage from './page'

beforeEach(() => {
  mocks.listRecipes.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('レシピが無いときの次の行動', () => {
  it('自分で作る入口と設定確認のリンクを並べて出す', async () => {
    render(React.createElement(RecipesPage))
    expect(await screen.findByText('使えるレシピがありません')).toBeTruthy()
    expect(screen.getByRole('link', { name: '自動化を自分で作る' }).getAttribute('href')).toBe('/automations/new')
    expect(screen.getByRole('link', { name: 'シナリオを自分で作る' }).getAttribute('href')).toBe('/scenarios')
    expect(screen.getByRole('link', { name: '機能設定を確認する' }).getAttribute('href')).toBe('/settings')
  })
})
