// @vitest-environment happy-dom
/* 結果が分からない後の確かめは、送る前に始まった取得中の読み取りに相乗りしない。fetch だけを差し替え、API の層は本物を通す。 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import ApprovalsTab from './approvals'
import AffiliateDrawer from './drawer'
import { resetUnconfirmedBulk } from './unconfirmed-bulk'
import type { AffiliateListRow } from './display'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(),
}))

type Status = 'pending' | 'approved'
const row = (approvalStatus: Status) => ({
  eventId: 'ev-1', friendName: 'お客様', affiliateId: 'af-1', affiliateName: '紹介者', offerName: '案件', conversionPointName: '購入',
  createdAt: '2026-10-01T00:00:00Z', approvalStatus, value: 1000, rewardAmount: 100,
})
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const server = { status: 'pending' as Status, hold: false, pendingReads: 0, held: [] as Array<(response: Response) => void>, send: null as null | (() => Promise<Response>) }

beforeEach(() => {
  Object.assign(server, { status: 'pending', hold: false, pendingReads: 0, held: [], send: null })
  setCsrfToken('csrf-test')
  clearApiReadCache()
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input))
    if (init?.method === 'PATCH') return server.send!()
    if (url.pathname === '/api/affiliates/af-1/report') return json({ success: true, data: { totalClicks: 1, linkCount: 1, friendAdds: 0, conversionsPending: 1, conversionsApproved: 0, conversionsRejected: 0, revenue: 0, confirmedReward: 0, byOffer: [], byLink: [] } })
    if (url.pathname !== '/api/conversions/approvals') return json({ success: true, data: [] })
    const status = url.searchParams.get('status')
    if (status === 'pending') {
      server.pendingReads += 1
      if (server.hold) return new Promise<Response>((resolve) => { server.held.push(resolve) })
    }
    return json({ success: true, data: status === server.status ? [row(server.status)] : [] })
  }))
})
afterEach(async () => {
  for (const release of server.held) release(json({ success: true, data: [] }))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  cleanup(); resetUnconfirmedBulk(); vi.unstubAllGlobals(); clearApiReadCache(); localStorage.clear()
})

it.each([
  ['5xx', async () => json({ success: false, error: '一時的な不調' }, 503)],
  ['時間切れ', async () => { throw new DOMException('timeout', 'TimeoutError') }],
])('%s の後は新しく読み、後から返った古い一覧を今の状態にしない', async (_name, send) => {
  render(<ApprovalsTab />)
  const button = await screen.findByRole('button', { name: '認める' })
  server.hold = true
  const before = api.conversionApprovals.list({ status: 'pending', limit: 200, offset: 0 })
  await waitFor(() => expect(server.held).toHaveLength(1))
  server.hold = false
  const reads = server.pendingReads
  server.send = async () => { server.status = 'approved'; return send() }
  fireEvent.click(button)
  await waitFor(() => expect(server.pendingReads).toBe(reads + 1))
  await screen.findByText(/結果を確認できません。一覧を読み直しました/)
  await act(async () => { server.held[0]!(json({ success: true, data: [row('pending')] })); await before })
  expect(screen.queryByRole('button', { name: '認める' })).toBeNull()
})

it('引き出しで認めた結果が分からない後も、承認待ちを新しく読む', async () => {
  const affiliate = { id: 'af-1', name: '紹介者', code: 'c1', commissionRate: 10, isActive: true, createdAt: '2026-08-01T00:00:00Z', friendId: null } as unknown as AffiliateListRow
  render(<AffiliateDrawer affiliate={affiliate} accountId="a" readonly={false} startInEdit={false} linkBaseUrl="https://example.invalid" onClose={() => {}} onChanged={() => {}} onStopRequest={() => {}} />)
  const button = await screen.findByRole('button', { name: /認める/ })
  server.hold = true
  void api.conversionApprovals.list({ status: 'pending', limit: 200, offset: 0 })
  await waitFor(() => expect(server.held).toHaveLength(1))
  server.hold = false
  const reads = server.pendingReads
  server.send = async () => { server.status = 'approved'; return json({ success: false }, 503) }
  fireEvent.click(button)
  await waitFor(() => expect(server.pendingReads).toBe(reads + 1))
  await waitFor(() => expect(screen.queryByRole('button', { name: /認める/ })).toBeNull())
  await waitFor(() => expect(screen.queryByText(/前の操作で結果を確認できない成果/)).toBeNull())
})

it('引き出しで認めた結果が分からず承認待ちのままなら、その人の引き出しにだけ知らせを残す', async () => {
  const person = (id: string) => ({ id, name: '紹介者', code: 'c1', commissionRate: 10, isActive: true, createdAt: '2026-08-01T00:00:00Z', friendId: null }) as unknown as AffiliateListRow
  const drawer = (id: string) => <AffiliateDrawer key={id} affiliate={person(id)} accountId="a" readonly={false} startInEdit={false} linkBaseUrl="https://example.invalid" onClose={() => {}} onChanged={() => {}} onStopRequest={() => {}} />
  const view = render(drawer('af-1'))
  server.send = async () => json({ success: false }, 503)
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await screen.findByText(/前の操作で結果を確認できない成果 1 件：お客様/)
  view.rerender(drawer('af-2'))
  await screen.findByText(/待っている成果はありません/)
  expect(screen.queryByText(/前の操作で結果を確認できない成果/)).toBeNull()
  view.rerender(drawer('af-1'))
  await screen.findByText(/前の操作で結果を確認できない成果 1 件：お客様/)
  fireEvent.click(screen.getByRole('button', { name: '確かめました' }))
  expect(screen.queryByText(/前の操作で結果を確認できない成果/)).toBeNull()
})
