// @vitest-environment happy-dom
/*
 * 受信箱の右の欄（本物の FriendInfoSidebar）を、日本と時差のある端末（タイ・UTC+7）で描く。
 * 「次回予約」のイベントと「次の自動配信」が、端末の時計ではなく日本時間で出ることを見る。
 * 通信の口（api）だけを差し替える。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
vi.mock('next/navigation', async original => ({ ...await original<typeof import('next/navigation')>(), useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const ok = <T,>(data: T) => Promise.resolve({ success: true as const, data })
  return {
    ...actual,
    api: {
      staff: { me: async () => ({ success: true, data: { role: 'owner', permissionViewKeys: ['/chats', '/friends'] } }) },
      friends: {
        get: (id: string) => ok({
          id, originalId: id, displayName: 'Kyohei Yamamoto', pictureUrl: null, isFollowing: true, metadata: {},
          realName: '山本 恭平', systemDisplayName: null, refCode: null, firstTrackedLinkName: null,
          createdAt: '2026-12-12T00:30:00.156', formSubmissions: [], formSubmissionTotal: 0, tags: [],
        }),
        mileage: () => ok({ summary: { programName: 'm', available: 0, pending: 0 }, history: [] }),
        richMenu: () => ok({ id: null, name: null, isDefault: true }),
        // 日本時間 12月12日 00:30 のイベントと、09:00 の自動配信。
        upcoming: () => ok({
          nextBooking: { kind: 'event_booking', id: 'event', title: '夜の相談会', startsAt: '2026-12-11T15:30:00.000Z', status: 'confirmed' },
          nextBookingError: false,
          nextAutoDelivery: { kind: 'scenario', id: 'scenario', name: 'フォロー配信', scheduledAt: '2026-12-12T09:00:00.000+09:00' },
          nextAutoDeliveryError: false,
        }),
        addTag: vi.fn(),
        removeTag: vi.fn(),
        updateMetadata: vi.fn(),
      },
      friendFields: { forFriend: () => ok({ items: [] }) },
      tags: { list: () => ok([]), create: vi.fn() },
      tagGroups: { list: () => ok([]) },
      ecCommerce: { orders: () => ok({ items: [] }) },
      chats: { update: vi.fn(), get: vi.fn() },
    },
  }
})
vi.mock('@/v8/booking/prepay-badge', () => ({ default: () => null }))
vi.mock('@/components/shared/entity-select', () => import('@/test-utils/entity-select-mock'))

import FriendInfoSidebar from './friend-info-sidebar'

const DEVICE_TIME_ZONE = 'Asia/Bangkok'
const originalTimeZone = process.env.TZ
beforeAll(() => { process.env.TZ = DEVICE_TIME_ZONE })
afterAll(() => {
  if (originalTimeZone === undefined) delete process.env.TZ
  else process.env.TZ = originalTimeZone
})

let host: HTMLDivElement
let root: Root

async function eventually(check: () => void, tries = 60) {
  let last: unknown
  for (let i = 0; i < tries; i += 1) {
    try { check(); return } catch (error) { last = error }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  }
  throw last
}

/** 「対応」の節の、見出しの隣の値。 */
function rowValue(label: string): string {
  const support = host.querySelector('[data-customer-info-panel] section[aria-label="対応"]')
  const term = [...(support?.querySelectorAll('dt') ?? [])].find((item) => item.textContent === label)
  return term?.nextElementSibling?.textContent ?? ''
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const values = new Map<string, string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  window.localStorage.setItem('lh_staff_role', 'owner')
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  window.localStorage.removeItem('lh_staff_role')
  delete document.documentElement.dataset.theme
  vi.unstubAllGlobals()
})

it('前提：端末はタイ（UTC+7）で動いている', () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(DEVICE_TIME_ZONE)
  expect(new Date('2026-12-11T15:30:00.000Z').getTimezoneOffset()).toBe(-420)
})

it('時差のある端末でも、次回予約のイベントと次の自動配信を日本時間で出す', async () => {
  await act(async () => {
    root.render(
      <FriendInfoSidebar
        friendId="friend-0"
        chatId="friend-0"
        accountId="account-a"
        revision={3}
        chatStatus={{ status: 'unread', notes: null }}
        operators={[{ id: 'op-k', name: 'Kenta' }]}
        operatorId="op-k"
      />,
    )
  })
  await eventually(() => { expect(rowValue('次回予約')).toContain('夜の相談会') })
  expect(rowValue('次回予約')).toBe('2026/12/12 00:30 夜の相談会')
  expect(rowValue('次の自動配信')).toBe('2026/12/12 09:00 フォロー配信')
  const bookingLink = host.querySelector<HTMLAnchorElement>('a[href="/events/bookings?id=event"]')
  expect(bookingLink?.title).toBe('夜の相談会 2026/12/12 00:30')
  expect(host.textContent).not.toContain('2026/12/11 22:30')
})
