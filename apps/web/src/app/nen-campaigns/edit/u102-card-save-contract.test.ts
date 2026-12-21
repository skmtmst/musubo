// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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

import ColumnIntros from '@/v8/nen-campaigns/column-intros'

beforeEach(() => {
  mocks.columns.mockResolvedValue({
    success: true,
    data: [
      {
        id: 'col-1',
        externalId: null,
        slug: 'autumn-food',
        title: '秋のごはん特集',
        category: null,
        excerpt: '',
        introText: '元の紹介文',
        articleUrl: '',
        publishedAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ],
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('コラムごとのカード内保存', () => {
  it('カード内で未保存・保存中・保存完了を案内し、固定保存帯は使わない', async () => {
    let finishSave!: (res: { success: true; data: { updatedAt: string } }) => void
    mocks.updateColumnMessage.mockImplementationOnce(
      () => new Promise((resolve) => { finishSave = resolve }),
    )

    const { container } = render(React.createElement(ColumnIntros))
    const textarea = await screen.findByDisplayValue('元の紹介文')
    expect(container.querySelector('[data-shared-part="sticky-bar"]')).toBeNull()

    fireEvent.change(textarea, { target: { value: '編集後の紹介文' } })
    expect(screen.getByText('変更があります。保存するまで反映されません。')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect((await screen.findAllByText('保存しています…')).length).toBeGreaterThan(0)

    await act(async () => {
      finishSave({ success: true, data: { updatedAt: '2026-10-02T00:00:00Z' } })
    })
    expect(await screen.findByText('この紹介文を保存しました')).toBeTruthy()
    expect(screen.queryByText('変更があります。保存するまで反映されません。')).toBeNull()
  })
})
