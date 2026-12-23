// @vitest-environment happy-dom
import React from 'react'
import { EVENT_DEFAULT_DRAFT as CREATE_DEFAULT_DRAFT, ENTRY_CUTOFF_OPTIONS, jstDay, jstTime } from '@/v8/events/shared'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatJpDateTime } from '@/v8/events/edit-format'
import {
  EVENT_CANCEL_DEADLINE_OPTIONS,
  EVENT_DEFAULT_DRAFT,
  EVENT_DESCRIPTION_MAX_LENGTH,
  EVENT_ENTRY_CUTOFF_OPTIONS,
  EVENT_NAME_MAX_LENGTH,
  deadlineOptionsWithSaved,
  deadlineSelectValue,
  parseDeadlineSelect,
  resolveEventMultiAccountIds,
} from './event-draft-shared'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  createSlot: vi.fn(),
  listSlots: vi.fn(),
  getEvent: vi.fn(),
  tagsList: vi.fn(),
}))

const stableRouter = { push: mocks.push, replace: mocks.replace }
const stableParams = new URLSearchParams()
const stableAccount = { selectedAccountId: 'a1', selectedAccount: { id: 'a1', name: '本店' }, accounts: [{ id: 'a1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/events/new',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    eventsApi: {
      ...actual.eventsApi,
      createEvent: mocks.createEvent,
      updateEvent: mocks.updateEvent,
      createSlot: mocks.createSlot,
      listSlots: mocks.listSlots,
      getEvent: mocks.getEvent,
    },
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: mocks.tagsList },
    },
  }
})

import EventsNewV8 from '@/v8/events/create'

const FORM_SRC = readFileSync(join(__dirname, '..', '..', 'v8', 'events', 'edit-form.tsx'), 'utf8')
const CREATE_SRC = readFileSync(join(__dirname, '..', '..', 'v8', 'events', 'create.tsx'), 'utf8')
const LIST_SRC = readFileSync(join(__dirname, '..', '..', 'v8', 'events', 'list.tsx'), 'utf8')
const BOOKINGS_SRC = readFileSync(join(__dirname, '..', '..', 'v8', 'events', 'bookings.tsx'), 'utf8')
const EDIT_PAGE_SRC = readFileSync(join(__dirname, '..', '..', 'app', 'events', 'edit', 'page.tsx'), 'utf8')

beforeEach(() => {
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
  mocks.createEvent.mockResolvedValue({ id: 'ev-1', is_published: 0 })
  mocks.createSlot.mockResolvedValue({ id: 'sl-1' })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('イベント作成・編集の共有契約', () => {
  it('multi の保存対象は現アカウントを必ず含め重複を除き、single は null を返す', () => {
    expect(resolveEventMultiAccountIds({ target_type: 'multi-account-dedup', account_ids: null }, 'a1')).toEqual(['a1'])
    expect(resolveEventMultiAccountIds({ target_type: 'multi-account-dedup', account_ids: [] }, 'a1')).toEqual(['a1'])
    expect(resolveEventMultiAccountIds({ target_type: 'multi-account-dedup', account_ids: ['a2', 'a1'] }, 'a1')).toEqual(['a2', 'a1'])
    expect(resolveEventMultiAccountIds({ target_type: 'multi-account-dedup', account_ids: ['a2'] }, 'a1')).toEqual(['a1', 'a2'])
    expect(resolveEventMultiAccountIds({ target_type: 'multi-account-dedup', account_ids: ['a1', 'a1'] }, 'a1')).toEqual(['a1'])
    expect(resolveEventMultiAccountIds({ target_type: 'multi-account-dedup', account_ids: '["a2"]' }, 'a1')).toEqual(['a1', 'a2'])
    expect(resolveEventMultiAccountIds({ target_type: 'multi-account-dedup', account_ids: '壊れた文字' }, 'a1')).toEqual(['a1'])
    expect(resolveEventMultiAccountIds({ target_type: 'single', account_ids: ['a2'] }, 'a1')).toBeNull()
    expect(resolveEventMultiAccountIds({}, 'a1')).toBeNull()
  })

  it('上限値・既定値・締切・取消選択肢は作成と編集で同一定義を共有する', () => {
    expect(EVENT_NAME_MAX_LENGTH).toBe(255)
    expect(EVENT_DESCRIPTION_MAX_LENGTH).toBe(20000)
    expect(EVENT_DEFAULT_DRAFT.approval_deadline_hours).toBe(24)
    expect(CREATE_DEFAULT_DRAFT).toBe(EVENT_DEFAULT_DRAFT)
    expect(CREATE_DEFAULT_DRAFT.cancel_deadline_hours_before).toBeNull()
    expect(EVENT_CANCEL_DEADLINE_OPTIONS[0]).toMatchObject({ value: 'none' })
    expect(EVENT_CANCEL_DEADLINE_OPTIONS[0]!.label).toContain('不可')
    expect(EVENT_CANCEL_DEADLINE_OPTIONS.some((o) => o.value === '0')).toBe(true)
    for (const v of ['1', '2', '3', '24', '48', '168']) {
      expect(EVENT_ENTRY_CUTOFF_OPTIONS.some((o) => o.value === v)).toBe(true)
    }
    expect(ENTRY_CUTOFF_OPTIONS.map((o) => o.value)).toEqual(EVENT_ENTRY_CUTOFF_OPTIONS.map((o) => o.value))

    const out = deadlineOptionsWithSaved(EVENT_ENTRY_CUTOFF_OPTIONS, 5)
    expect(out.some((o) => o.value === '5' && o.label === '保存済み：開始の5時間前まで')).toBe(true)
    expect(out.findIndex((o) => o.value === '5')).toBeGreaterThan(out.findIndex((o) => o.value === '3'))
    expect(out.findIndex((o) => o.value === '5')).toBeLessThan(out.findIndex((o) => o.value === '24'))
    expect(deadlineOptionsWithSaved(EVENT_ENTRY_CUTOFF_OPTIONS, 2)).toHaveLength(EVENT_ENTRY_CUTOFF_OPTIONS.length)
    expect(deadlineOptionsWithSaved(EVENT_ENTRY_CUTOFF_OPTIONS, null)).toHaveLength(EVENT_ENTRY_CUTOFF_OPTIONS.length)

    expect(deadlineSelectValue(null)).toBe('none')
    expect(deadlineSelectValue(undefined)).toBe('none')
    expect(deadlineSelectValue(0)).toBe('0')
    expect(deadlineSelectValue(2)).toBe('2')
    expect(parseDeadlineSelect('none')).toBeNull()
    expect(parseDeadlineSelect('0')).toBe(0)
    expect(parseDeadlineSelect('2')).toBe(2)
  })

  it('イベント作成画面は下書き保存で is_published: 0 を送り、禁止パターンを残さない', async () => {
    expect(FORM_SRC).not.toMatch(/const DEFAULT_DRAFT: EventDetail = \{/)
    expect(CREATE_SRC).not.toMatch(/const DEFAULT_DRAFT: EventDetail = \{/)
    expect(LIST_SRC).not.toMatch(/function Kpi\(/)
    expect(BOOKINGS_SRC).not.toMatch(/function EventKpi\(/)
    expect(CREATE_SRC).not.toContain('いつでもキャンセルできる')
    expect(EDIT_PAGE_SRC).not.toContain('承認するまで枠は確保されません')

    render(React.createElement(EventsNewV8))
    const nameInput = await waitFor(() => {
      const el = document.querySelector('#ev-new-name') as HTMLInputElement | null
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.change(nameInput, { target: { value: '体験イベント' } })
    const dateInput = document.querySelector('#ev-new-date') as HTMLInputElement | null
    const startInput = document.querySelector('#ev-new-start') as HTMLInputElement | null
    const endInput = document.querySelector('#ev-new-end') as HTMLInputElement | null
    const capInput = document.querySelector('#ev-new-cap') as HTMLInputElement | null
    if (dateInput) fireEvent.change(dateInput, { target: { value: '2026-12-20' } })
    if (startInput) fireEvent.change(startInput, { target: { value: '10:00' } })
    if (endInput) fireEvent.change(endInput, { target: { value: '11:00' } })
    if (capInput) fireEvent.change(capInput, { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: /下書き/ }))
    await waitFor(() => expect(mocks.createEvent).toHaveBeenCalledWith(
      'a1',
      expect.objectContaining({ name: '体験イベント', is_published: 0 }),
    ))
  })

  it.each([
    ['2026-09-30T15:00:00Z', '00:00'],
    ['2026-09-30T23:59:59Z', '08:59'],
    ['2026-10-01T00:00:00Z', '09:00'],
  ])('一覧と編集の日本時間は同じ暦日と時刻になる: %s', (at, time) => {
    expect(jstDay(at)).toBe('10/1（木）')
    expect(jstTime(at)).toBe(time)
    expect(formatJpDateTime(at)).toMatch(new RegExp(`10月1日 ${time}$`))
  })

  it('編集画面の日時表示は端末の時間帯に依存しない', () => {
    expect(formatJpDateTime('2026-10-16T16:30:00Z')).toMatch(/10月17日 01:30$/)
    expect(jstDay('2026-10-16T16:30:00Z')).toBe('10/17（土）')
    expect(jstTime('2026-10-16T16:30:00Z')).toBe('01:30')
  })
})
