// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
const state = vi.hoisted(() => ({ search: '' }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(state.search) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account' }) }))
vi.mock('@/v8/nen-campaigns/edit', () => ({ default: ({ campaignKey }: { campaignKey: string }) => <p>配信設定：{campaignKey}</p> }))
vi.mock('@/v8/nen-campaigns/column-intros', () => ({ default: ({ columnId }: { columnId: string }) => <p>コラム：{columnId || '全件'}</p> }))
import NenColumnEditPage from './page'
afterEach(cleanup)
test.each([
  ['campaignKey=nen-column-autumn', 'コラム：nen-column-autumn'],
  ['key=order_thanks', '配信設定：order_thanks'],
  ['', 'コラム：全件'],
  ['key=order_thanks&campaignKey=col-2', '配信設定：order_thanks'],
])('編集URL %s を対応する編集先へつなぐ', (search, expected) => {
  state.search = search
  render(<NenColumnEditPage />)
  expect(screen.getByText(expected)).toBeTruthy()
})
