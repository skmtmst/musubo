// @vitest-environment happy-dom
/*
 * U お客様表示確認の描画試験。主な状態（未指定・読み込み失敗・正常）と、
 * オンラインURLの扱いの注記を守る。
 */
import { DEFAULT_CUSTOMER_LOOK } from '@line-crm/shared'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const getEvent = vi.hoisted(() => vi.fn())
const listSlots = vi.hoisted(() => vi.fn())
const searchParams = vi.hoisted(() => ({ value: 'id=e1' }))

const preview = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/customer-booking-preview', () => ({ default: (props: unknown) => { preview(props); return null } }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: { ...actual.api, accountSettings: { ...actual.api.accountSettings, getCustomerLook: async () => ({ success: true, data: { look: DEFAULT_CUSTOMER_LOOK } }) } },
    eventsApi: { ...actual.eventsApi, getEvent, listSlots },
  }
})

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(searchParams.value),
}))

vi.mock('next/link', () => ({
  default: ({ children, ...p }: { children?: React.ReactNode } & Record<string, unknown>) => (
    <a {...(p as React.AnchorHTMLAttributes<HTMLAnchorElement>)}>{children}</a>
  ),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1' }),
}))

vi.mock('@/components/shell/page-chrome', async () => ({ ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
}))

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import EventPreviewPage from './page'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  searchParams.value = 'id=e1'
  preview.mockClear()
  getEvent.mockReset()
  listSlots.mockReset()
  getEvent.mockResolvedValue({
    id: 'e1',
    name: '秋のしつけ教室',
    venue_name: '店内スペース',
    venue_url: 'https://example.test/room',
    description: 'はじめての方向けです。',
    is_published: 1,
    requires_approval: 0,
  })
  listSlots.mockResolvedValue({
    items: [
      {
        id: 'slot-1',
        event_id: 'e1',
        starts_at: '2099-06-01T01:00:00.000Z',
        ends_at: '2099-06-01T02:00:00.000Z',
        capacity: 10,
        is_active: 1,
        sort_order: 1,
      },
    ],
  })
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
})

async function renderPage() {
  await act(async () => { root.render(<EventPreviewPage />) })
  await act(async () => {
    for (let step = 0; step < 10; step += 1) await Promise.resolve()
  })
}

describe('U お客様表示の確認', () => {
  it('idが無いときは選び直しだけを出す', async () => {
    searchParams.value = ''
    await renderPage()
    expect(host.textContent).toContain('確認するイベントが指定されていません')
    expect(getEvent).not.toHaveBeenCalled()
    expect(listSlots).not.toHaveBeenCalled()
  })

  it('読み込みに失敗したら開き直しを出す', async () => {
    getEvent.mockRejectedValueOnce(new Error('down'))
    await renderPage()
    expect(host.textContent).toContain('開き直す')
    const retry = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === '開き直す')!
    await act(async () => { retry.click() })
    expect(preview.mock.lastCall?.[0].event.name).toBe('秋のしつけ教室')
    expect(getEvent).toHaveBeenCalledTimes(2)
  })

  it('お客様に見える内容だけを出し、URLの扱いを注記する', async () => {
    await renderPage()
    expect(preview.mock.lastCall?.[0].event.name).toBe('秋のしつけ教室')
    expect(preview.mock.lastCall?.[0].event.description).toBe('はじめての方向けです。')
    expect(preview.mock.lastCall?.[0].event.venue_name).toBe('店内スペース')
    // URLそのものは出さず、確定後に案内する旨だけ出す。
    expect(JSON.stringify(preview.mock.lastCall?.[0])).not.toContain('https://example.test/room')
    expect(host.textContent).toContain('オンラインのURLは、確定した申込にだけ見せます。')
    expect(preview.mock.lastCall?.[0].event.slots).toHaveLength(1)
  })

  it('非公開の枠は出さず、選べる枠がない状態を表示する', async () => {
    listSlots.mockResolvedValue({ items: [{ id: 'inactive', is_active: 0, capacity: 123, starts_at: '2099-06-01T01:00:00.000Z', ends_at: '2099-06-01T02:00:00.000Z' }] })
    await renderPage()
    expect(preview.mock.lastCall?.[0].event.slots).toHaveLength(0)
    expect(host.textContent).not.toContain('定員 123人')
  })
})
