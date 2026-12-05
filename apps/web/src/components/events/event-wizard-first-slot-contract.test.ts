// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BULK_SLOT_LIMIT, generateBulkSlots } from './bulk-slot-generator'
import { saveInitialSlot, type InitialSlotCache } from '@/v8/events/save-initial-slot'

const mocks = vi.hoisted(() => ({
  createEvent: vi.fn(),
  createSlots: vi.fn(),
  listSlots: vi.fn(),
  updateSlot: vi.fn(),
  push: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/events/new',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    accounts: [{ id: 'acc-1', name: 'テスト店' }],
    selectedAccount: { id: 'acc-1', name: 'テスト店' },
    selectedAccountId: 'acc-1',
    loading: false,
  }),
}))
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
      tags: { list: async () => ({ success: true, data: [] }) },
      folders: { list: async () => ({ success: true, data: [] }) },
    },
    eventsApi: {
      ...actual.eventsApi,
      createEvent: mocks.createEvent,
      createSlots: mocks.createSlots,
      listSlots: mocks.listSlots,
      updateSlot: mocks.updateSlot,
    },
  }
})

import EventsCreateV8 from '@/v8/events/create'

beforeEach(() => {
  mocks.createEvent.mockReset().mockResolvedValue({ id: 'ev-new-9', name: '見学会', version: 1 })
  mocks.createSlots.mockReset().mockResolvedValue({
    items: [{ id: 'slot-1', starts_at: '2026-12-20T01:00:00.000Z', ends_at: '2026-12-20T02:00:00.000Z', capacity: 10, version: 1 }],
  })
  mocks.listSlots.mockReset().mockResolvedValue({ items: [] })
  mocks.updateSlot.mockReset().mockResolvedValue({
    id: 'slot-1',
    starts_at: '2026-12-20T03:00:00.000Z',
    ends_at: '2026-12-20T04:00:00.000Z',
    capacity: 20,
    version: 2,
  })
  mocks.push.mockReset()
})

afterEach(cleanup)

describe('イベント作成の最初の予約枠と一括作成上限', () => {
  it('saveInitialSlotは初回にcreateSlotsを呼び、変更後の再送では同じ枠IDを版付きupdateSlotで更新する', async () => {
    let cache: InitialSlotCache | null = null
    const input1 = {
      starts_at: '2026-12-20T01:00:00.000Z',
      ends_at: '2026-12-20T02:00:00.000Z',
      capacity: 10,
      client_key: 'first-slot:ev-new-9',
    }
    await saveInitialSlot({
      api: { createSlots: mocks.createSlots, listSlots: mocks.listSlots, updateSlot: mocks.updateSlot },
      accountId: 'acc-1',
      eventId: 'ev-new-9',
      input: input1,
      cached: cache,
      capture: (next) => { cache = next },
    })
    expect(mocks.createSlots).toHaveBeenCalledWith('acc-1', 'ev-new-9', [input1])
    expect(mocks.updateSlot).not.toHaveBeenCalled()

    const input2 = { ...input1, capacity: 20 }
    await saveInitialSlot({
      api: { createSlots: mocks.createSlots, listSlots: mocks.listSlots, updateSlot: mocks.updateSlot },
      accountId: 'acc-1',
      eventId: 'ev-new-9',
      input: input2,
      cached: cache,
      capture: (next) => { cache = next },
    })
    expect(mocks.createSlots).toHaveBeenCalledTimes(1)
    expect(mocks.updateSlot).toHaveBeenCalledWith(
      'acc-1',
      'ev-new-9',
      'slot-1',
      { starts_at: input2.starts_at, ends_at: input2.ends_at, capacity: 20 },
      1,
    )
  })

  it('イベント作成画面の保存はイベント作成後にfirst-slotキー付きで最初の枠を保存する', async () => {
    const { container } = render(React.createElement(EventsCreateV8))
    const nameInput = await screen.findByLabelText(/イベント名/)
    fireEvent.change(nameInput, { target: { value: '冬の体験会' } })
    const setById = (id: string, value: string) => {
      const el = container.querySelector(`#${id}`)
      if (el) fireEvent.change(el, { target: { value } })
    }
    setById('ev-new-date', '2027-01-15')
    setById('ev-new-start', '10:00')
    setById('ev-new-end', '11:00')
    setById('ev-new-cap', '10')
    fireEvent.click(screen.getByRole('button', { name: /下書き.*保存|作成|保存/ }))

    await waitFor(() => expect(mocks.createSlots).toHaveBeenCalledTimes(1))
    expect(mocks.createEvent).toHaveBeenCalledTimes(1)
    expect(mocks.createEvent.mock.invocationCallOrder[0]).toBeLessThan(mocks.createSlots.mock.invocationCallOrder[0])
    expect(mocks.createSlots.mock.calls[0][1]).toBe('ev-new-9')
    expect(mocks.createSlots.mock.calls[0][2][0]).toMatchObject({ client_key: 'first-slot:ev-new-9' })
  })

  it('一括作成の枠数生成は500件上限を超えたときに上限超過として検知できる', () => {
    expect(BULK_SLOT_LIMIT).toBe(500)
    const generated = generateBulkSlots({
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      time_patterns: [
        { start: '10:00', end: '11:00' },
        { start: '14:00', end: '15:00' },
      ],
      capacity: 10,
    })
    expect(generated.length).toBeGreaterThan(BULK_SLOT_LIMIT)
  })
})
