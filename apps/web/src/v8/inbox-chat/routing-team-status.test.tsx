// @vitest-environment happy-dom
/*
 * 割り当てと返事の期限の「過ぎたら知らせる先」は、通知チームを読めなかった時に失敗と出して読み直せ、
 * 読み込み中・失敗の時に保存したチームを「今は選べません」と言わない。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
      escalateTeamId: 'team-1',
      version: 1,
    },
  })
})

afterEach(() => {
  cleanup()
})

async function openDrawer() {
  render(<InboxRulesPopover accountId="acc-1" />)
  fireEvent.click(screen.getByRole('button', { name: '対応ルール' }))
  fireEvent.click(await screen.findByRole('button', { name: '割り当てと返事の期限' }))
  await screen.findByDisplayValue('30')
}
const teamValue = () => screen.getByRole('button', { name: '過ぎたら知らせる先' }).parentElement?.querySelector('[data-choice-value]')?.textContent ?? ''

describe('過ぎたら知らせる先の読み込みの状態', () => {
  it('通知チームを読めない時は失敗と出し、窓の「もう一度読み込む」で読み直すと名前に戻る', async () => {
    fx.listTeams.mockReset()
    fx.listTeams.mockResolvedValueOnce({ success: false, error: 'offline' })
    fx.listTeams.mockResolvedValue({ success: true, data: [{ id: 'team-1', name: '店長', archivedAt: null }] })
    await openDrawer()
    await waitFor(() => expect(teamValue()).toBe('通知チームを読み込めませんでした'))
    fireEvent.click(screen.getByRole('button', { name: '過ぎたら知らせる先' }))
    const picker = await waitFor(() => { const dialogs = screen.getAllByRole('dialog'); const last = dialogs[dialogs.length - 1]; expect(within(last).queryByRole('button', { name: 'もう一度読み込む' })).not.toBeNull(); return last })
    fireEvent.click(within(picker).getByRole('button', { name: 'もう一度読み込む' }))
    await waitFor(() => expect(fx.listTeams).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(within(picker).getByRole('radio', { name: '通知チーム：店長' })).toBeTruthy())
  })

  it('通信が切れて読めない時も失敗と出す', async () => {
    fx.listTeams.mockReset()
    fx.listTeams.mockRejectedValue(new TypeError('Failed to fetch'))
    await openDrawer()
    await waitFor(() => expect(teamValue()).toBe('通知チームを読み込めませんでした'))
  })

  it('読み込み中は、保存したチームを「今は選べません」と言わない', async () => {
    fx.listTeams.mockReset()
    fx.listTeams.mockReturnValue(new Promise(() => {}))
    await openDrawer()
    await waitFor(() => expect(teamValue()).toContain('読み込み中'))
  })

  it('読み終えて保存したチームが無い時だけ、選び直しを求める', async () => {
    fx.listTeams.mockResolvedValue({ success: true, data: [{ id: 'team-2', name: '別のチーム', archivedAt: null }] })
    await openDrawer()
    await waitFor(() => expect(teamValue()).toBe('通知チームは今は選べません'))
  })
})

const confirmOf = (dialog: HTMLElement) => within(dialog).getAllByRole('button').filter((button) => /^(選択する|選ぶ)$/.test(button.textContent ?? '')).at(-1) as HTMLButtonElement

it('通知チームを読めない時も、窓に失敗を出したまま「担当者だけに知らせる」を選べる', async () => {
  fx.listTeams.mockReset()
  fx.listTeams.mockResolvedValue({ success: false, error: 'offline' })
  await openDrawer()
  await waitFor(() => expect(teamValue()).toBe('通知チームを読み込めませんでした'))
  fireEvent.click(screen.getByRole('button', { name: '過ぎたら知らせる先' }))
  const picker = await waitFor(() => { const dialogs = screen.getAllByRole('dialog'); const last = dialogs[dialogs.length - 1]; expect(within(last).queryByRole('button', { name: 'もう一度読み込む' })).not.toBeNull(); return last })
  fireEvent.click(within(picker).getByRole('radio', { name: '担当者だけに知らせる' }))
  expect(confirmOf(picker).disabled).toBe(false)
})
