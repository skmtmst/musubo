// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventDetail } from '@/lib/api'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    listEvents: vi.fn(),
    getEvent: vi.fn(),
    saveRule: vi.fn(),
  }
})

vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    eventsApi: {
      ...actual.eventsApi,
      listEvents: (...args: unknown[]) => fx.listEvents(...args),
      getEvent: (...args: unknown[]) => fx.getEvent(...args),
    },
  }
})
vi.mock('@/lib/api/helpers/gap2', async (original) => {
  const actual = await original<typeof import('@/lib/api/helpers/gap2')>()
  return {
    ...actual,
    bookingMakeupApi: {
      ...actual.bookingMakeupApi,
      rule: (...args: unknown[]) => fx.saveRule(...args),
    },
  }
})

import { MakeupRuleSection } from './makeup-rule-section'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeEvent = (accountId: string): EventDetail => ({
  id: 'ev-1',
  line_account_id: accountId,
  name: 'ヨガ初級',
  version: 1,
  makeup_rule_json: JSON.stringify({
    enabled: true,
    cutoffHours: 24,
    validDays: 30,
    monthlyCap: 2,
    target: 'same_kind',
    targetIds: [],
  }),
} as unknown as EventDetail)

beforeEach(() => {
  vi.clearAllMocks()
  fx.listEvents.mockResolvedValue({ items: [], total: 0 })
})

afterEach(() => {
  cleanup()
})

describe('振替の決まり窓のアンマウント・店切替時のロック保持', () => {
  it('振替の決まり窓で保存通信中に店A→店B→店Aと切り替えて窓を開き直しても通信完了まで二重保存しない', async () => {
    const holdSave = deferred<{ data: { rule: unknown; revision: number } }>()
    fx.saveRule.mockReturnValue(holdSave.promise)

    const view = render(
      <MakeupRuleSection accountId="acc-1" event={makeEvent('acc-1')} busy={false} onEditState={vi.fn()} onSaved={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '振替の決まりを編集する' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.saveRule).toHaveBeenCalledTimes(1))

    view.rerender(
      <MakeupRuleSection accountId="acc-2" event={makeEvent('acc-2')} busy={false} onEditState={vi.fn()} onSaved={vi.fn()} />,
    )
    view.rerender(
      <MakeupRuleSection accountId="acc-1" event={makeEvent('acc-1')} busy={false} onEditState={vi.fn()} onSaved={vi.fn()} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
    expect(fx.saveRule).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ data: { rule: {}, revision: 2 } })
      await Promise.resolve()
    })
  })
})
