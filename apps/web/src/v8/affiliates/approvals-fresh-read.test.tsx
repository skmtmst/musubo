// @vitest-environment happy-dom
/* 結果が分からない後の確かめは、送る前に始まった取得中の読み取りに相乗りしない。fetch だけを差し替え、API の層は本物を通す。 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import ApprovalsTab from './approvals'
import AffiliateDrawer from './drawer'
import { resetUnconfirmedBulk } from './unconfirmed-bulk'
import { resetFollowupLeft } from './followup-left'
import type { AffiliateListRow } from './display'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(),
}))

const toastSpy = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', async (original) => ({ ...(await original<typeof import('@/components/shared/toast')>()), notifyToast: toastSpy }))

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
  cleanup(); resetUnconfirmedBulk(); resetFollowupLeft(); toastSpy.mockClear(); vi.unstubAllGlobals(); clearApiReadCache(); localStorage.clear()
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

function renderDrawer() {
  const affiliate = { id: 'af-1', name: '紹介者', code: 'c1', commissionRate: 10, isActive: true, createdAt: '2026-08-01T00:00:00Z', friendId: null } as unknown as AffiliateListRow
  render(<AffiliateDrawer affiliate={affiliate} accountId="a" readonly={false} startInEdit={false} linkBaseUrl="https://example.invalid" onClose={() => {}} onChanged={() => {}} onStopRequest={() => {}} />)
}

it('引き出しで認めた結果が分からない後も、承認待ちを新しく読む', async () => {
  renderDrawer()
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

const noticeLeftBody = { success: false, code: 'approval_notice_incomplete', error: '承認は保存しました。LINEの知らせは、まだ送れていません。［残りの処理をやり直す］を押すと、知らせだけを送り直します。', data: { id: 'ev-1', approvalStatus: 'approved', approvedAt: 'T1' } }
const noticeNote = /お客様 ?\S* の成果：承認は保存しました。LINEの知らせは、まだ送れていません/

it.each([
  ['一覧', () => { render(<ApprovalsTab />) }],
  ['引き出し', () => { renderDrawer() }],
])('%s：残りが知らせだけの時のやり直しは、知らせだけを送る印を付けて送り、また断られても印を保つ', async (_name, open) => {
  open()
  server.send = async () => { server.status = 'approved'; return json(noticeLeftBody, 422) }
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await screen.findByText(noticeNote)

  server.send = async () => json(noticeLeftBody, 422)
  fireEvent.click(await screen.findByRole('button', { name: '残りの処理をやり直す' }))
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(2))
  await waitFor(() => expect(screen.getByRole('button', { name: '残りの処理をやり直す' }).hasAttribute('disabled')).toBe(false))

  server.send = async () => json({ success: true, data: { id: 'ev-1', approvalStatus: 'approved', alreadySet: true } })
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  await waitFor(() => expect(screen.queryByText(noticeNote)).toBeNull())
  const sent = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init!.body)))
  expect(sent).toEqual([
    { status: 'approved', expectedStatus: 'pending' },
    { status: 'approved', expectedStatus: 'approved', only: 'notice', approvedAt: 'T1' },
    { status: 'approved', expectedStatus: 'approved', only: 'notice', approvedAt: 'T1' },
  ])
})

const patches = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init!.body)))
const leaveNoticeNote = async () => {
  render(<ApprovalsTab />)
  server.send = async () => { server.status = 'approved'; return json(noticeLeftBody, 422) }
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await screen.findByText(noticeNote)
}

it('知らせだけのやり直しで、ほかにも残りがあると返されたら、次はいつもの送り直しで残りをやり直す', async () => {
  await leaveNoticeNote()
  server.send = async () => json({ success: false, code: 'approval_followup_incomplete', error: '承認は保存しました。報酬の記録が承認と食い違っているため、知らせは送っていません。', data: { id: 'ev-1', approvalStatus: 'approved' } }, 422)
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  await screen.findByText(/お客様 ?\S* の成果：承認は保存しました。報酬の記録が承認と食い違っている/)
  server.send = async () => json({ success: true, data: { id: 'ev-1', approvalStatus: 'approved', alreadySet: true } })
  await waitFor(() => expect(screen.getByRole('button', { name: '残りの処理をやり直す' }).hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  await waitFor(() => expect(patches()).toHaveLength(3))
  expect(patches()[2]).toEqual({ status: 'approved', expectedStatus: 'approved' })
})

it('知らせを送る相手か設定が無いと返されたら、控えから外して理由を出す', async () => {
  await leaveNoticeNote()
  server.send = async () => json({ success: false, code: 'approval_notice_none', error: '知らせを送る相手か設定が無いため、LINEの知らせは送っていません。', data: { id: 'ev-1', approvalStatus: 'approved' } }, 422)
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.stringMatching(/お客様 ?\S* の成果：入力を直してください。知らせを送る相手か設定が無いため、LINEの知らせは送っていません。/), { tone: 'error' }))
  expect(screen.queryByText(noticeNote)).toBeNull()
})

it('知らせを送る相手か設定が無い返事の文が日本語でない時も、原文を出さず案内を出す', async () => {
  await leaveNoticeNote()
  server.send = async () => json({ success: false, code: 'approval_notice_none', error: 'API error: 422', data: { id: 'ev-1', approvalStatus: 'approved' } }, 422)
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.stringMatching(/お客様 ?\S* の成果：入力を直してください。/), { tone: 'error' }))
  expect(toastSpy).not.toHaveBeenCalledWith(expect.stringContaining('API error'), expect.anything())
  expect(screen.queryByText(noticeNote)).toBeNull()
})

it('知らせだけのやり直しで承認の版が変わっていたら、控えから外して一覧を読み直す', async () => {
  await leaveNoticeNote()
  const reads = server.pendingReads
  server.send = async () => json({ success: false, code: 'approval_conflict', error: '状態が変わりました。読み直してください。', data: { id: 'ev-1', currentStatus: 'approved' } }, 409)
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.stringContaining('状態が変わったので、やり直しを止めました'), { tone: 'error' }))
  expect(screen.queryByText(noticeNote)).toBeNull()
  await waitFor(() => expect(server.pendingReads).toBeGreaterThan(reads))
})

const leftBody = { success: false, code: 'approval_followup_incomplete', error: '承認は保存しました。後の処理（報酬の記録・マイル・案件の動作）が終わっていません。もう一度送ると、残った処理だけをやり直します。', data: { id: 'ev-1', approvalStatus: 'approved' } }
const savedNote = /お客様 ?\S* の成果：承認は保存しました。後の処理/

it.each([
  ['日本語', leftBody.error, /の成果：承認は保存しました。後の処理（報酬の記録・マイル・案件の動作）が終わっていません。もう一度送ると、残った処理だけをやり直します。$/],
  ['英語', 'Follow-up failed', /の成果：判断は保存しました。後の処理（報酬の記録・マイル・案件の動作）が終わっていません。「残りの処理をやり直す」を押してください。$/],
  ['空', '', /の成果：判断は保存しました。/], ['無し', undefined, /の成果：判断は保存しました。/], ['型違い', { reason: 1 }, /の成果：判断は保存しました。/],
])('後の処理が残った時のサーバーの文が%sでも、日本語で次にすることが分かる', async (_name, error, shown) => {
  render(<ApprovalsTab />)
  server.send = async () => { server.status = 'approved'; return json({ ...leftBody, error }, 422) }
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await screen.findByText(shown)
  expect(screen.queryByText(/API error|Follow-up/)).toBeNull()
  expect(screen.getByRole('button', { name: '残りの処理をやり直す' })).toBeTruthy()
})

it.each([
  ['一覧', () => { render(<ApprovalsTab />) }],
  ['引き出し', () => { renderDrawer() }],
])('%s：承認は保存済みで後の処理が残った時は失敗と言わず、同じ判断を送り直してやり直せる', async (_name, open) => {
  open()
  server.send = async () => { server.status = 'approved'; return json(leftBody, 422) }
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await screen.findByText(savedNote)
  expect(screen.queryByText(/入力を直してください|できませんでした。もう一度お試し/)).toBeNull()
  await waitFor(() => expect(screen.queryByRole('button', { name: /^認める/ })).toBeNull())

  server.send = async () => json({ success: false }, 503)
  fireEvent.click(await screen.findByRole('button', { name: '残りの処理をやり直す' }))
  await screen.findByText(/やり直せたか確認できません/)
  expect(screen.getByText(savedNote)).toBeTruthy()

  server.send = async () => json({ success: true, data: { id: 'ev-1', approvalStatus: 'approved', alreadySet: true } })
  await waitFor(() => expect(screen.getByRole('button', { name: '残りの処理をやり直す' }).hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  await waitFor(() => expect(screen.queryByText(savedNote)).toBeNull())
  const sent = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init!.body)))
  expect(sent).toEqual([
    { status: 'approved', expectedStatus: 'pending' },
    { status: 'approved', expectedStatus: 'approved' },
    { status: 'approved', expectedStatus: 'approved' },
  ])
})

it.each([
  ['一覧', () => { render(<ApprovalsTab />) }],
  ['引き出し', () => { renderDrawer() }],
])('%s：承認は済み、知らせが届いたか分からない時は、確かめるよう伝え、やり直しのボタンを出さない', async (_name, open) => {
  open()
  const notice = 'LINEの知らせが届いたか分かりません。紹介者に届いたか確かめてください。'
  server.send = async () => { server.status = 'approved'; return json({ success: true, data: { id: 'ev-1', approvalStatus: 'approved', notice } }) }
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(notice, { tone: 'error' }))
  expect(screen.queryByRole('button', { name: '残りの処理をやり直す' })).toBeNull()
})

it('引き出しで結果が分からない時は、失敗と言い切らず確かめる知らせを残す', async () => {
  renderDrawer()
  server.send = async () => json({ success: false }, 503)
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await screen.findByText(/前の操作で結果を確認できない成果 1 件/)
  expect(toastSpy).toHaveBeenCalledWith('成果を決められたか確認できません。今の状態を読み直します。', { tone: 'error' })
  expect(toastSpy).not.toHaveBeenCalledWith(expect.stringContaining('決められませんでした'))
})

it.each([['英語', 'Return limit'], ['空', ''], ['無し', undefined], ['型違い', { reason: 1 }]])('認め直しを断られた時のサーバーの文が%sなら、額も振込も促さず、運営への問い合わせを案内する', async (_name, error) => {
  render(<ApprovalsTab />)
  server.send = async () => json({ success: false, code: 'approval_return_limit', error, data: { id: 'ev-1', currentStatus: 'pending', amount: 300 } }, 422)
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  const guide = await screen.findByText(/^認め直せませんでした。.*手で振り込まずに、運営にお問い合わせください。$/)
  expect(guide.textContent).not.toMatch(/振り込んでください|[¥￥0-9]|明細|API error|Return limit/)
})

it('認め直しを断られたら、入力の誤りとは言わず、理由と手で払う額をそのまま出す', async () => {
  const reason = '認め直せませんでした。差し引いた分を一度返しているため、もう一度は自動で返せません。¥300 は手で振り込んでください。'
  render(<ApprovalsTab />)
  server.send = async () => json({ success: false, code: 'approval_return_limit', error: reason, data: { id: 'ev-1', currentStatus: 'pending', amount: 300 } }, 422)
  fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
  await screen.findByText(reason)
  expect(screen.queryByText(/入力を直してください/)).toBeNull()
})


it('認め直しを断る返事の本文が技術文でも、原文を表示せず運営への問い合わせを案内する', async () => {
  const approve = vi.spyOn(api.conversionApprovals, 'approve').mockRejectedValueOnce(
    new ApiError(422, 'API error: 422', 'approval_return_limit', { id: 'ev-1', currentStatus: 'pending', amount: 300 }),
  )
  try {
    render(<ApprovalsTab />)
    fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
    expect(await screen.findByText(/手で振り込まずに、運営にお問い合わせください。/)).toBeTruthy()
    expect(screen.queryByText('API error: 422')).toBeNull()
  } finally {
    approve.mockRestore()
  }
})
