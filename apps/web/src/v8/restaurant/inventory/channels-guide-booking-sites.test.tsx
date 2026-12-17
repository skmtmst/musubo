// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* A06：はじめにやること「グルメサイトと連携する」の合図と、予約経路の連携の画面のつなぎ。 */
const calls = vi.hoisted(() => ({ fetch: vi.fn(), addresses: vi.fn(), issue: vi.fn(), complete: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }))
vi.mock('@/lib/api', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/api')>(), fetchApi: calls.fetch }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: {
  listIntakeAddresses: calls.addresses, issueIntakeAddress: calls.issue, completeBookingSitesStep: calls.complete,
} }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
vi.mock('@/components/shared/use-permission-lock-reason', () => ({ usePermissionLockReason: () => undefined }))

import ChannelsBoard from './channels'
import { BOOKING_SITES_ANCHOR, BOOKING_SITES_COMPLETE_SIGNAL, BOOKING_SITES_SAVED_SIGNAL, emitGuideSignal } from '@/v8/onboarding/public/guide-overlay/index'

const signals: string[] = []
const listen = (event: Event) => { const anchor = (event as CustomEvent<{ anchor?: string }>).detail?.anchor; if (anchor) signals.push(anchor) }
beforeEach(() => {
  vi.resetAllMocks()
  signals.length = 0
  window.addEventListener('lh:v8:guide-signal', listen)
  calls.fetch.mockResolvedValue({ data: [], total: 0 })
  calls.complete.mockResolvedValue({ success: true, data: { storeId: 's', bookingSites: { address: true, confirmed: true } } })
})
afterEach(() => { window.removeEventListener('lh:v8:guide-signal', listen); cleanup() })

it('取り込みアドレスのカードに案内の目印を付け、発行できたら手順1の合図を出す', async () => {
  calls.addresses.mockResolvedValue({ data: [] })
  calls.issue.mockResolvedValue({ success: true, data: { id: 'i', storeId: 's', localPart: 'r-x', address: 'r-x@rs.example.test', graceDays: 90 } })
  const { container } = render(<ChannelsBoard accountId="a" storeId="s" storeName="本店" date="2026-12-16" canEdit />)
  fireEvent.click(await screen.findByRole('button', { name: '発行する' }))
  await waitFor(() => expect(signals).toContain(BOOKING_SITES_ANCHOR))
  expect(container.querySelector(`[data-guide-anchor="${BOOKING_SITES_ANCHOR}"]`)?.getAttribute('aria-labelledby')).toBe('rs-intake-title')
})

it('［完了して次へ］の合図で印を残し、残せたら保存の合図を返す', async () => {
  calls.addresses.mockResolvedValue({ data: [{ id: 'i', address: 'r-x@rs.example.test' }] })
  render(<ChannelsBoard accountId="a" storeId="s" storeName="本店" date="2026-12-16" canEdit />)
  await screen.findByDisplayValue('r-x@rs.example.test')
  emitGuideSignal(BOOKING_SITES_COMPLETE_SIGNAL)
  await waitFor(() => expect(signals).toContain(BOOKING_SITES_SAVED_SIGNAL))
  expect(calls.complete).toHaveBeenCalledWith('a', 's')
})

it('アドレスが無い・保存できない時は進めず、理由を出す', async () => {
  calls.addresses.mockResolvedValue({ data: [] })
  render(<ChannelsBoard accountId="a" storeId="s" storeName="本店" date="2026-12-16" canEdit />)
  await screen.findByRole('button', { name: '発行する' })
  emitGuideSignal(BOOKING_SITES_COMPLETE_SIGNAL)
  expect(await screen.findByText('先に取り込みアドレスを発行してください。')).toBeTruthy()
  expect(calls.complete).not.toHaveBeenCalled()
  cleanup()
  calls.addresses.mockResolvedValue({ data: [{ id: 'i', address: 'r-x@rs.example.test' }] })
  calls.complete.mockRejectedValue(new Error('network'))
  render(<ChannelsBoard accountId="a" storeId="s" storeName="本店" date="2026-12-16" canEdit />)
  await screen.findByDisplayValue('r-x@rs.example.test')
  emitGuideSignal(BOOKING_SITES_COMPLETE_SIGNAL)
  expect(await screen.findByText('完了にできませんでした。もう一度押してください。')).toBeTruthy()
  expect(signals).not.toContain(BOOKING_SITES_SAVED_SIGNAL)
})
