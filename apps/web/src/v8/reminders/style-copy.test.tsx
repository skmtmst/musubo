// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountStyle } from '@line-crm/shared'

const fixture = vi.hoisted(() => ({
  account: 'acc-1',
  style: 'restaurant' as AccountStyle,
  list: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.account }) }))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ data: { style: fixture.style }, error: null, reload: vi.fn(), stale: false, status: 'ready' as const }),
}))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: fixture.list } } }
})

import { EMPTY_BASICS, ReminderBasicsFormV8, type ReminderTemplateV8 } from './basics-form'

function Host({ onRequestTemplate }: { onRequestTemplate: (t: ReminderTemplateV8) => void }) {
  const [value, onChange] = useState(EMPTY_BASICS)
  return (
    <ReminderBasicsFormV8
      value={value}
      onChange={onChange}
      appliedTemplateId={null}
      pendingFieldMatch={null}
      onRequestTemplate={onRequestTemplate}
      onFieldMatchHandled={() => {}}
      onFieldsReady={() => {}}
      onEventsReady={() => {}}
    />
  )
}

beforeEach(() => {
  fixture.style = 'restaurant'
  fixture.list.mockReset().mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
})

it('飲食店では予約の前日案内ひな形と基準日説明にGoogle Meetを出さない', () => {
  const picked = vi.fn()
  render(<Host onRequestTemplate={picked} />)
  expect(document.body.textContent).not.toContain('Google Meet')
  fireEvent.click(screen.getAllByRole('button', { name: 'このひな形を使う' })[0])
  expect(picked).toHaveBeenCalledTimes(1)
  const template = picked.mock.calls[0][0] as ReminderTemplateV8
  expect(template.id).toBe('booking-day-before')
  expect(template.step.messageContent).not.toContain('Google Meet')
  expect(template.step.messageContent).toContain('ご予約')
})

it('面談（consult）のときだけ予約の前日案内ひな形にGoogle Meetが入る', () => {
  fixture.style = 'consult'
  const picked = vi.fn()
  render(<Host onRequestTemplate={picked} />)
  expect(document.body.textContent).toContain('Google Meet')
  fireEvent.click(screen.getAllByRole('button', { name: 'このひな形を使う' })[0])
  const template = picked.mock.calls[0][0] as ReminderTemplateV8
  expect(template.step.messageContent).toContain('Google Meet')
})
