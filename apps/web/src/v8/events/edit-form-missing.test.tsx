// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EVENT_DEFAULT_DRAFT } from '@/components/events/event-draft-shared'

const updateEvent = vi.hoisted(() => vi.fn())
const paymentSave = vi.hoisted(() => vi.fn())

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccount: { id: 'acc-1', name: '見本の店', liffId: 'liff-1' },
    accounts: [{ id: 'acc-1', name: '見本の店', country: null, isActive: true }],
  }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/v8/booking-payments/public/menu-payment/index', () => ({
  MenuPaymentCard: () => null,
  PaymentConflictError: class extends Error {},
  useMenuPayment: () => ({ dirty: false, save: paymentSave }),
}))
vi.mock('./makeup-rule-section', () => ({ MakeupRuleSection: () => null }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) } },
    eventsApi: {
      ...actual.eventsApi,
      getEvent: vi.fn().mockResolvedValue({ ...EVENT_DEFAULT_DRAFT, id: 'ev-1', name: '体験レッスン', version: 2 }),
      listSlots: vi.fn().mockResolvedValue({ items: [] }),
      updateEvent,
    },
  }
})

import EventForm from './edit-form'

beforeEach(() => {
  updateEvent.mockReset()
  paymentSave.mockReset().mockResolvedValue(undefined)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(cleanup)

it('イベント名を空にして別タブから保存を押しても保存できません＋赤枠＋概要の名前欄へ移り、入力すると消えて保存できる', async () => {
  updateEvent.mockResolvedValueOnce({ ...EVENT_DEFAULT_DRAFT, id: 'ev-1', name: '新しい体験レッスン', version: 3 })
  render(<EventForm accountId="acc-1" eventId="ev-1" />)

  const name = await screen.findByLabelText('イベント名') as HTMLInputElement
  expect(name.value).toBe('体験レッスン')
  fireEvent.change(name, { target: { value: '   ' } })

  fireEvent.click(screen.getByRole('tab', { name: '3. 公開設定' }))
  fireEvent.click(screen.getByRole('button', { name: '公開設定を保存する' }))

  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。イベント名を入れてください。')
  const revealedName = await screen.findByLabelText('イベント名') as HTMLInputElement
  await waitFor(() => expect(document.activeElement).toBe(revealedName))
  expect(revealedName.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText('イベント名は必須です')).toBeTruthy()
  expect(updateEvent).not.toHaveBeenCalled()

  fireEvent.change(revealedName, { target: { value: '新しい体験レッスン' } })
  expect(revealedName.getAttribute('aria-invalid')).not.toBe('true')
  expect(screen.queryByText('イベント名は必須です')).toBeNull()
  expect(document.querySelector('[data-missing-input]')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '概要を保存する' }))
  await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
})
