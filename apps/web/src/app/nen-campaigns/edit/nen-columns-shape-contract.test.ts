// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  columns: vi.fn(),
  updateColumnMessage: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))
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
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        columns: mocks.columns,
        updateColumnMessage: mocks.updateColumnMessage,
      },
    },
  }
})

import { formatDay } from '@/lib/format'
import ColumnIntros from '@/v8/nen-campaigns/column-intros'

beforeEach(() => {
  mocks.columns.mockResolvedValue({
    success: true,
    data: [
      {
        id: 'col-1',
        externalId: null,
        slug: 'spring-food',
        title: '春のごはん特集',
        category: null,
        excerpt: '',
        introText: '既存の紹介文です',
        articleUrl: 'https://example.com/spring',
        publishedAt: '2026-10-05T00:00:00Z',
        updatedAt: '2026-10-06T00:00:00Z',
      },
      {
        id: 'col-2',
        externalId: null,
        slug: 'draft-col',
        title: '下書きコラム',
        category: null,
        excerpt: '',
        introText: '',
        articleUrl: '',
        publishedAt: null,
        updatedAt: '2026-10-06T00:00:00Z',
      },
    ],
  })
  mocks.updateColumnMessage.mockResolvedValue({
    success: true,
    data: { updatedAt: '2026-10-07T00:00:00Z' },
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('管理画面 NENコラム編集の読み込みと保存', () => {
  it('NenColumnのintroTextとpublishedAtを表示し、変更をupdateColumnMessageへ送る', async () => {
    render(React.createElement(ColumnIntros))
    const textarea = (await screen.findByDisplayValue('既存の紹介文です')) as HTMLTextAreaElement
    expect(mocks.columns).toHaveBeenCalledWith('account-a')
    expect(screen.getByText('春のごはん特集')).toBeTruthy()
    expect(screen.getByText(formatDay('2026-10-05T00:00:00Z'))).toBeTruthy()
    expect(screen.getByText('未公開')).toBeTruthy()

    fireEvent.change(textarea, { target: { value: '新しい紹介文です' } })
    const saveButtons = screen.getAllByRole('button', { name: '保存する' })
    fireEvent.click(saveButtons[0])

    await waitFor(() => {
      expect(mocks.updateColumnMessage).toHaveBeenCalledWith(
        'account-a',
        'col-1',
        '新しい紹介文です',
        '2026-10-06T00:00:00Z',
      )
    })
  })
})
