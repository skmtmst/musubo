// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    role: 'owner' as string | null,
    getRouting: vi.fn(),
    saveRouting: vi.fn(),
    listMarks: vi.fn(),
    listTeams: vi.fn(),
  }
})

vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => fx.role,
}))
vi.mock('@/components/shared/toast', () => ({ notifySaved: vi.fn(), notifyToast: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      supportMarks: {
        ...actual.api.supportMarks,
        list: (...args: unknown[]) => fx.listMarks(...args),
      },
      notifications: {
        ...actual.api.notifications,
        teams: {
          ...actual.api.notifications.teams,
          list: (...args: unknown[]) => fx.listTeams(...args),
        },
      },
    },
  }
})
vi.mock('@/lib/api/helpers/gap1', async (original) => {
  const actual = await original<typeof import('@/lib/api/helpers/gap1')>()
  return {
    ...actual,
    inboxRoutingApi: {
      ...actual.inboxRoutingApi,
      get: (...args: unknown[]) => fx.getRouting(...args),
      save: (...args: unknown[]) => fx.saveRouting(...args),
    },
  }
})

import InboxRulesPopover from './rules-popover'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.role = 'owner'
  fx.listMarks.mockResolvedValue({ success: true, data: [] })
  fx.listTeams.mockResolvedValue({ success: true, data: [] })
  fx.getRouting.mockResolvedValue({
    data: {
      strategy: 'none',
      enabled: true,
      firstResponseMinutes: 30,
      businessHoursOnly: false,
      escalateTeamId: null,
      version: 1,
    },
  })
})

afterEach(() => {
  cleanup()
})

describe('InboxRulesPopover 親境界をまたぐ RoutingDrawer の保存ロック保持', () => {
  it('RoutingDrawer の保存通信中に一時的な権限未確定（!canManage で RoutingDrawer アンマウント）を挟んで戻っても inboxRoutingApi.save を2回呼ばない', async () => {
    const holdSave = deferred<{ data: unknown }>()
    fx.saveRouting.mockReturnValue(holdSave.promise)

    const view = render(<InboxRulesPopover accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: '対応ルール' }))
    fireEvent.click(await screen.findByRole('button', { name: '割り当てと返事の期限' }))
    const minutesInput = await screen.findByDisplayValue('30')
    fireEvent.change(minutesInput, { target: { value: '45' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.saveRouting).toHaveBeenCalledTimes(1))

    // 一時的に role=null となり InboxRulesPopover の条件分岐で RoutingDrawer がアンマウントされる
    fx.role = null
    view.rerender(<InboxRulesPopover accountId="acc-1" />)
    fx.role = 'owner'
    view.rerender(<InboxRulesPopover accountId="acc-1" />)

    const minutesInput2 = await screen.findByDisplayValue('30')
    fireEvent.change(minutesInput2, { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(fx.saveRouting).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({
        data: {
          strategy: 'none',
          enabled: true,
          firstResponseMinutes: 45,
          businessHoursOnly: false,
          escalateTeamId: null,
          version: 2,
        },
      })
      await Promise.resolve()
    })
  })
})
