// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null }) }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', () => ({
  ApiError: class extends Error { status?: number; code?: string },
  api: {
    tags: { list: vi.fn(async () => ({ success: true, data: [] })) },
    nenCampaigns: { columnAudience: vi.fn(async () => ({ success: true, data: { count: 0 } })), createColumn: vi.fn() },
  },
}))

import ColumnNewV8 from '@/v8/nen-campaigns/column-new'

afterEach(() => { cleanup() })

describe('コラム作成の補助操作', () => {
  it('「前のコラムを下敷きにする」の補助操作と一覧リンクを描画する', () => {
    render(React.createElement(ColumnNewV8))
    expect(screen.getByText('前のコラムを下敷きにする')).toBeTruthy()
    const link = screen.getByRole('link', { name: /一覧で元のコラムを選びます/ })
    expect(link.getAttribute('href')).toBe('/nen-campaigns?tab=columns')
  })
})
