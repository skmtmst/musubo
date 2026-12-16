// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HealthPanelV8 } from './health'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const mocks = vi.hoisted(() => ({
  health: vi.fn(),
  alerts: vi.fn(),
  history: vi.fn(),
  lineReceipts: vi.fn(),
  retryAlertNotifications: vi.fn(),
  acknowledgeAlert: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      operations: {
        ...actual.api.operations,
        health: mocks.health,
        alerts: mocks.alerts,
        history: mocks.history,
        lineReceipts: mocks.lineReceipts,
        retryAlertNotifications: mocks.retryAlertNotifications,
        acknowledgeAlert: mocks.acknowledgeAlert,
      },
    },
  }
})

beforeEach(() => {
  const now = new Date().toISOString()
  mocks.health.mockReset().mockResolvedValue({
    success: true,
    data: {
      overallStatus: 'warning',
      lastCheckedAt: now,
      latestRun: {
        id: 'run-1',
        lineAccountId: 'acc-1',
        scopeKey: 'acc-1',
        windowStartedAt: now,
        source: 'scheduled',
        status: 'completed',
        overallStatus: 'warning',
        actorId: null,
        startedAt: now,
        completedAt: now,
        errorMessage: null,
        results: [],
      },
    },
  })
  mocks.alerts.mockReset().mockResolvedValue({
    success: true,
    data: [
      {
        id: 'alert-1',
        lineAccountId: 'acc-1',
        checkKey: 'webhook',
        severity: 'danger',
        status: 'open',
        summary: 'Webhook応答に遅延があります',
        firstDetectedAt: now,
        lastDetectedAt: now,
        acknowledgedAt: null,
        acknowledgedById: null,
        version: 1,
        events: [],
        notification: { total: 1, sent: 0, failed: 1, queued: 0, sending: 0, unconfigured: 0 },
      },
    ],
  })
  mocks.history.mockReset().mockResolvedValue({ success: true, data: [] })
  mocks.lineReceipts.mockReset().mockResolvedValue({ success: true, data: [] })
  mocks.retryAlertNotifications.mockReset()
  mocks.acknowledgeAlert.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('アラート行の「通知をやり直す」を二度押ししても1回しか送らず、押したボタンだけスピナーになり隣の「確認済みにする」は連動して回らず、失敗時に戻る', async () => {
  let rejectRetry!: (reason?: unknown) => void
  mocks.retryAlertNotifications.mockImplementationOnce(
    () => new Promise((_resolve, reject) => { rejectRetry = reject }),
  )

  render(
    <HealthPanelV8
      accountId="acc-1"
      accountCount={1}
      canManage
      manualRunRequest={0}
      onSeverity={() => {}}
    />,
  )

  const retryBtn = await screen.findByRole('button', { name: '通知をやり直す' })
  const ackBtn = screen.getByRole('button', { name: '確認済みにする' })

  fireEvent.click(retryBtn)
  fireEvent.click(retryBtn)

  expect(mocks.retryAlertNotifications).toHaveBeenCalledTimes(1)
  expect(mocks.retryAlertNotifications).toHaveBeenCalledWith('alert-1', 'acc-1')

  await waitFor(() => {
    expect(retryBtn.getAttribute('aria-busy')).toBe('true')
  })
  // 隣の「確認済みにする」は連動して回らない
  expect(ackBtn.getAttribute('aria-busy')).not.toBe('true')
  expect((ackBtn as HTMLButtonElement).disabled).toBe(true)

  await act(async () => {
    rejectRetry(new Error('network'))
  })

  await waitFor(() => {
    expect(retryBtn.getAttribute('aria-busy')).not.toBe('true')
    expect((retryBtn as HTMLButtonElement).disabled).toBe(false)
    expect((ackBtn as HTMLButtonElement).disabled).toBe(false)
  })
})
