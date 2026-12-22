// @vitest-environment happy-dom
/*
 * 受信箱の頭の「対応ルール」（XqSvX）。押してもページを移らず、その場で小窓を開く。
 * - 押すと小窓が開き、対応マークと自動で付く決まりを出す（ページへのリンクではない）
 * - 読み込めないときは理由と「もう一度読み込む」
 * - 担当者・管理者は不在の切り替えができ、閲覧のみには出さない
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  getPresence: vi.fn(),
  presence: vi.fn(),
  heartbeat: vi.fn(),
  role: 'staff' as 'owner' | 'admin' | 'staff' | 'viewer' | null,
}))

vi.mock('@/lib/api', () => ({
  api: { supportMarks: { list: (...args: unknown[]) => fx.list(...args) } },
}))
vi.mock('@/lib/api/helpers/gap1', () => ({
  inboxRoutingApi: {
    getPresence: (...args: unknown[]) => fx.getPresence(...args),
    presence: (...args: unknown[]) => fx.presence(...args),
    heartbeat: (...args: unknown[]) => fx.heartbeat(...args),
  },
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => fx.role,
}))

import InboxRulesPopover from './rules-popover'
import { useInboxPresenceHeartbeat } from './use-inbox-presence-heartbeat'

const mark = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, color: '#b3261e', isDefault: false, autoOnInbound: false, displayOrder: 0, createdAt: '', friendCount: 0, automationRules: [], ...extra,
})

function HeartbeatProbe({ enabled }: { enabled: boolean }) {
  useInboxPresenceHeartbeat(enabled)
  return <div>probe</div>
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fx.list.mockReset()
  fx.getPresence.mockReset().mockResolvedValue({ data: { away: false } })
  fx.presence.mockReset().mockResolvedValue({ data: { away: true } })
  fx.heartbeat.mockReset().mockResolvedValue({ data: { away: false } })
  fx.role = 'staff'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('対応ルールの小窓', () => {
  test('押すとページを移らずに小窓を開き、マークと決まりを出す', async () => {
    fx.list.mockResolvedValue({ success: true, data: [mark('m1', '未対応', { autoOnInbound: true }), mark('m2', '保留')] })
    render(<InboxRulesPopover accountId="acc-1" />)
    const button = screen.getByRole('button', { name: '対応ルール' })
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('href')).toBeNull()
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(screen.getByText('受信したとき自動で付く')).toBeTruthy())
    expect(screen.getByRole('dialog', { name: '対応ルール' })).toBeTruthy()
    expect(screen.getByText('保留')).toBeTruthy()
    expect(screen.getByText('手動だけ')).toBeTruthy()
    expect(fx.list).toHaveBeenCalledWith('acc-1')
  })

  test('読み込めないときは理由と「もう一度読み込む」', async () => {
    fx.list.mockResolvedValueOnce({ success: false, error: 'x' })
    fx.list.mockResolvedValueOnce({ success: true, data: [mark('m1', '対応中')] })
    render(<InboxRulesPopover accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: '対応ルール' }))
    await waitFor(() => expect(screen.getByText('対応ルールを読み込めませんでした。')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    await waitFor(() => expect(screen.getByText('対応中')).toBeTruthy())
  })

  test('不在の状態を読み込み、不在への切り替えと解除ができる', async () => {
    fx.list.mockResolvedValue({ success: true, data: [] })
    fx.getPresence.mockResolvedValueOnce({ data: { away: false } })
    fx.presence
      .mockResolvedValueOnce({ data: { away: true } })
      .mockResolvedValueOnce({ data: { away: false } })
    render(<InboxRulesPopover accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: '対応ルール' }))
    const setAway = await screen.findByRole('button', { name: '不在にする' })
    await act(async () => { fireEvent.click(setAway) })
    expect(fx.presence).toHaveBeenCalledWith(true)
    const clearAway = await screen.findByRole('button', { name: '不在を解除する' })
    await act(async () => { fireEvent.click(clearAway) })
    expect(fx.presence).toHaveBeenCalledWith(false)
  })

  test('不在の状態を確認できないときは失敗の帯を出し、閲覧のみには操作を出さない', async () => {
    fx.list.mockResolvedValue({ success: true, data: [] })
    fx.getPresence.mockRejectedValueOnce(new Error('network'))
    const { rerender } = render(<InboxRulesPopover accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: '対応ルール' }))
    expect(await screen.findByText(/不在の状態を確認できませんでした/)).toBeTruthy()

    fx.role = 'viewer'
    fx.getPresence.mockClear()
    rerender(<InboxRulesPopover accountId="acc-1" />)
    expect(screen.queryByRole('button', { name: /不在/ })).toBeNull()
    expect(fx.getPresence).not.toHaveBeenCalled()
  })

  test('受信箱の操作時だけ在席の心拍を送り、5分以内の連続操作は間引く', () => {
    const { rerender } = render(<HeartbeatProbe enabled={false} />)
    fireEvent.pointerDown(window)
    expect(fx.heartbeat).not.toHaveBeenCalled()

    rerender(<HeartbeatProbe enabled />)
    expect(fx.heartbeat).not.toHaveBeenCalled()
    fireEvent.pointerDown(window)
    expect(fx.heartbeat).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(window, { key: 'a' })
    expect(fx.heartbeat).toHaveBeenCalledTimes(1)
  })
})
