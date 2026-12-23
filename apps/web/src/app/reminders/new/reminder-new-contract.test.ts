// @vitest-environment happy-dom
/*
 * V8 リマインダ作成のフォルダ読込失敗と再読込復旧を実描画で確かめる。
 */
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ list: vi.fn() }))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a' }) }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: fx.list },
      friendFields: { ...actual.api.friendFields, list: async () => ({ success: true, data: [] }) },
    },
    eventsApi: {
      ...actual.eventsApi,
      listEvents: async () => ({ success: true, data: { items: [] } }),
    },
  }
})

import { EMPTY_BASICS, ReminderBasicsFormV8 } from '@/v8/reminders/basics-form'

function Host() {
  const [value, onChange] = useState(EMPTY_BASICS)
  return React.createElement(ReminderBasicsFormV8, {
    value,
    autoSelectBookingFolder: true,
    onChange,
    appliedTemplateId: null,
    pendingFieldMatch: null,
    onRequestTemplate: () => {},
    onFieldMatchHandled: () => {},
    onFieldsReady: () => {},
    onEventsReady: () => {},
  })
}

beforeEach(() => {
  fx.list.mockReset()
})

afterEach(cleanup)

describe('V8 リマインダ作成のフォルダ読み込み失敗', () => {
  it('フォルダの読み込み失敗時は選び直せる表示と再読込ボタンを出し、押すと再取得して復旧する', async () => {
    fx.list
      .mockResolvedValueOnce({ success: false, error: 'offline' })
      .mockResolvedValueOnce({ success: true, data: [{ id: 'f1', name: '予約用', color: '#2f6fde', displayOrder: 0, itemCount: 1 }] })

    render(React.createElement(Host))

    const folderButton = await screen.findByRole('button', { name: 'フォルダ', exact: true })
    await waitFor(() => expect(folderButton.textContent).toContain('フォルダを読み込めませんでした'))
    expect(document.body.textContent).not.toContain('フォルダ分けは準備中です')
    expect(document.querySelector('select[disabled]')).toBeNull()

    const retry = screen.getByRole('button', { name: 'もう一度読み込む' })
    fireEvent.click(retry)

    await waitFor(() => expect(fx.list).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(folderButton.textContent).toBe('予約用'))
    expect(screen.queryByRole('button', { name: 'もう一度読み込む' })).toBeNull()
  })
})
