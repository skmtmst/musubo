// @vitest-environment happy-dom
/* 確定を断られた後の読み取りの新しさ。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import { AffiliatePaymentConfirmDialog } from './dialogs'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const preview = (amount: number, targetVersion: string) => json({ success: true, data: {
  affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount, conversionCount: 1, periodFrom: null, periodTo: '2026-10-31T14:59:59.999Z',
  closeDate: null, paymentDate: null, bankDestination: null, breakdown: [], targetVersion,
} })
const server = { now: () => preview(1000, 'v1'), hold: false, held: [] as Array<(response: Response) => void> }

beforeEach(() => {
  Object.assign(server, { now: () => preview(1000, 'v1'), hold: false, held: [] })
  setCsrfToken('csrf-test')
  clearApiReadCache()
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const { pathname } = new URL(String(input))
    if (pathname.endsWith('/confirm')) return json({ success: false, code: 'SETTLEMENT_CHANGED', error: 'x' }, 409)
    if (pathname.endsWith('/preview')) return server.hold ? new Promise<Response>((resolve) => { server.held.push(resolve) }) : server.now()
    if (pathname.endsWith('/settlements')) return json({ success: true, data: { items: [], truncated: false } })
    if (pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-1', name: '本人', role: 'owner', permissionKeys: [] } })
    return json({ success: true, data: { id: 'aff-1' } })
  }))
})
afterEach(async () => {
  for (const release of server.held) release(preview(1000, 'v1'))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  cleanup(); vi.unstubAllGlobals(); clearApiReadCache(); localStorage.clear(); sessionStorage.clear()
})

it('対象が変わったと断られた後は、押す前に始まった読み取りの答えを使わない', async () => {
  render(<AffiliatePaymentConfirmDialog target={{ id: 'aff-1', name: '山田太郎' }} accountId="acc-1" settlement={null} periodTo={null} onClose={() => {}} onConfirmed={() => {}} onShowSettled={() => {}} />)
  const button = await screen.findByRole('button', { name: /¥1,000 で確定する/ })
  clearApiReadCache()
  server.hold = true
  void api.affiliates.paymentPreview('aff-1', 'acc-1')
  await waitFor(() => expect(server.held).toHaveLength(1))
  server.hold = false
  server.now = () => preview(2500, 'v2')
  fireEvent.click(button)
  await screen.findByRole('button', { name: /¥2,500 で確定する/ })
  expect(screen.getByText(/今回の送信では確定していません/)).toBeTruthy()
})
