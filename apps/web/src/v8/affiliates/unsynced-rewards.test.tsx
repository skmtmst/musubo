// @vitest-environment happy-dom
/* 締めを止めている成果の一覧と、1件ずつのやり直し。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AffiliateApprovalNotice, AffiliateUnsyncedReward } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { UnsyncedRewards } from './unsynced-rewards'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const lost = () => { throw new TypeError('Failed to fetch') }
const item = (eventId: string, extra: Partial<AffiliateUnsyncedReward> = {}): AffiliateUnsyncedReward =>
  ({ eventId, affiliateName: '山田太郎', amount: 1200, occurredAt: '2026-10-05T03:00:00.000Z', kind: 'reversal', friendName: '田中', place: 'here', fixable: true, ...extra })
const list = (items: AffiliateUnsyncedReward[], count = items.length, unfixableCount = 0) => json({ success: true, data: { count, unfixableCount, items } })
const refuse = (status: number, code: string, error: string) => () => json({ success: false, code, error }, status)
const server = { list: (() => list([])) as () => Response | Promise<Response>, retry: lost as () => Response | Promise<Response>, retries: [] as unknown[], reads: [] as Array<string | null>, pages: [] as string[] }
const onChanged = vi.fn()
const RETRY = '残りの処理をやり直す'

beforeEach(() => {
  verifiedStaffRole('owner')
  setCsrfToken('csrf-test')
  clearApiReadCache()
  Object.assign(server, { list: () => list([item('ev-1')]), retry: lost, retries: [], reads: [], pages: [] })
  onChanged.mockClear()
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input))
    if (pathname === '/api/affiliate-settlements/unsynced-rewards') { server.reads.push(searchParams.get('lineAccountId')); server.pages.push(`${searchParams.get('page')}/${searchParams.get('noticePage')}`); return server.list() }
    if (pathname.endsWith('/retry')) { server.retries.push([init?.method, pathname, JSON.parse(String(init?.body))]); return server.retry() }
    if (pathname === '/api/staff/me') return json({ success: true, data: readStaffIdentity() })
    return json({ success: true, data: [] })
  }))
})
afterEach(() => { cleanup(); clearToastsForTest(); verifiedStaffRole(null); vi.unstubAllGlobals(); clearApiReadCache() })

const view = (props: Partial<React.ComponentProps<typeof UnsyncedRewards>> = {}) =>
  <><UnsyncedRewards key={props.accountId ?? 'acc-1'} accountId="acc-1" fallback={['成果承認から直してください。']} onChanged={onChanged} {...props} /><ToastHost /></>
const rows = async () => { await screen.findByRole('list', { name: '反映が終わっていない成果' }); return screen.getAllByRole('listitem') }
const retryButton = (row: HTMLElement) => within(row).getByRole('button', { name: new RegExp(RETRY) })
const openConfirm = async () => { fireEvent.click(retryButton((await rows())[0]!)); return screen.findByRole('dialog', { name: '残りの処理をやり直しますか？' }) }
const send = async (dialog: HTMLElement) => act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'やり直す' })) })

it('1行に紹介者・額・成果の日・食い違いの種類を出し、別の店の物は店や友だちの名前を出さない', async () => {
  server.list = () => list([
    item('ev-1'), item('ev-2', { kind: 'approval', friendName: null, place: 'other' }), item('ev-3', { friendName: null, place: 'none' }),
    item('ev-4', { affiliateName: null, friendName: null, fixable: false }),
  ], 24, 1)
  render(view())
  const shown = await rows()
  expect(shown.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^山田太郎・¥1,20010月5日（月）・取り消しの反映待ち・田中残りの処理をやり直す$/),
    expect.stringMatching(/・承認の反映待ち・別の店の成果残りの処理をやり直す$/),
    expect.stringMatching(/・取り消しの反映待ち・成果地点なし残りの処理をやり直す$/),
    expect.stringMatching(/^紹介者が外れた成果・.*運営へお問い合わせください$/),
  ])
  expect(within(shown[3]!).queryByRole('button')).toBeNull()
  expect(screen.getByText('24件中 1〜20件')).toBeTruthy()
  expect(screen.getByText(/1 件は、紹介者が外れているため、この画面からは直せません。運営へお問い合わせください。/)).toBeTruthy()
  expect(screen.queryByText('全部終わると締められます。')).toBeNull()
  expect(screen.queryByRole('button', { name: /まとめて/ })).toBeNull()
})

it('確かめの窓で知らせとマイルの事を伝え、押した1件だけを送り、終わったら一覧と見込みを読み直す', async () => {
  server.list = () => list([item('ev/1'), item('ev-2', { affiliateName: '佐藤花子' })])
  server.retry = () => { server.list = () => list([item('ev-2', { affiliateName: '佐藤花子' })]); return json({ success: true, data: { eventId: 'ev/1' } }) }
  render(view())
  const dialog = await openConfirm()
  expect(server.retries).toEqual([])
  expect(dialog.textContent).toContain('まだ送っていない知らせとマイルも、ここで1回だけ済ませます。')
  expect(dialog.textContent).toContain('山田太郎・¥1,200')
  await send(dialog)
  expect(server.retries).toEqual([['POST', '/api/affiliate-settlements/unsynced-rewards/ev%2F1/retry', { lineAccountId: 'acc-1' }]])
  await screen.findByText('山田太郎 の残りの処理が終わりました。')
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onChanged).toHaveBeenCalledTimes(1)
})

it('やめれば何も送らない', async () => {
  render(view())
  const dialog = await openConfirm()
  fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect([server.retries.length, onChanged.mock.calls.length]).toEqual([0, 0])
})

it('続けて2回押しても、送るのは1回だけ', async () => {
  let answer!: (response: Response) => void
  server.retry = () => new Promise<Response>((resolve) => { answer = resolve })
  render(view())
  const dialog = await openConfirm()
  const button = within(dialog).getByRole('button', { name: 'やり直す' })
  await act(async () => { fireEvent.click(button); fireEvent.click(button) })
  expect(server.retries).toHaveLength(1)
  await act(async () => { answer(json({ success: true, data: { eventId: 'ev-1' } })) })
})

it.each([
  ['もう無い', refuse(404, 'UNSYNCED_NOT_FOUND', 'この成果の食い違いは、もうありません。読み直してください')],
  ['判断が変わった', refuse(409, 'VERSION_CONFLICT', 'ほかの人が、この成果の判断を変えました。読み直してください')],
  ['記録が残った', refuse(422, 'REWARD_SYNC_LEFT', '残りの処理が終わりませんでした。もう一度押してください')],
])('%s時は、サーバーの理由をそのまま出し、一覧を読み直す', async (_name, answer) => {
  server.retry = answer
  render(view())
  await send(await openConfirm())
  const { error } = await answer().json() as { error: string }
  expect((await screen.findByRole('alert')).textContent).toBe(error)
  expect([server.reads.length, onChanged.mock.calls.length]).toEqual([2, 1])
  expect(screen.queryByText(/終わりました。$/)).toBeNull()
})

it('報酬の記録だけ直って知らせやマイルが残った時は、一覧が消えても残る知らせで伝える', async () => {
  const text = '報酬の記録は直りました。知らせ・マイル・案件の動作に残りがあります。成果承認で［残りの処理をやり直す］を押してください'
  server.retry = () => { server.list = () => list([]); return refuse(422, 'REWARD_FOLLOWUP_LEFT', text)() }
  const ui = render(view())
  await send(await openConfirm())
  await screen.findByText('反映は終わりました。もう一度、期間を締められます。')
  ui.rerender(<ToastHost />)
  expect(screen.getByText(text)).toBeTruthy()
})

it.each([['途切れた', lost], ['500', () => json({ success: false }, 500)]])('返事が%s時は、失敗とも済んだとも言わず、一覧を読み直す', async (_name, answer) => {
  server.retry = answer
  render(view())
  await send(await openConfirm())
  expect((await screen.findByRole('alert')).textContent).toMatch(/終わったか、確認できませんでした。.*二度動きません。/)
  expect(document.body.textContent).not.toMatch(/失敗しました|処理が終わりました/)
  expect([server.reads.length, onChanged.mock.calls.length]).toEqual([2, 1])
})

it('一覧を読めない時は、終わったとは言わず、前からの直し方と読み直しを出す', async () => {
  server.list = lost
  render(view())
  await screen.findByText('止めている成果の一覧を読めませんでした。')
  expect(screen.getByText('成果承認から直してください。')).toBeTruthy()
  expect(screen.queryByText(/反映は終わりました/)).toBeNull()
  server.list = () => list([item('ev-1')])
  fireEvent.click(screen.getByRole('button', { name: '一覧を読み直す' }))
  expect(await rows()).toHaveLength(1)
})

it.each([
  ['閲覧のみ', () => verifiedStaffRole('viewer', ['affiliate.settlement.close', '/conversions', 'conversion.approval.edit']), false, 'オーナーと管理者だけが使えます'],
  ['画面が閲覧のみの時のオーナー', () => verifiedStaffRole('owner'), true, '成果承認の権限が必要です'],
  ['権限の鍵を全部持つスタッフ', () => verifiedStaffRole('staff', ['affiliate.settlement.close', '/conversions', 'conversion.approval.edit']), false, 'オーナーと管理者だけが使えます'],
])('%sには、押せない理由の付いた灰色のボタンを出す', async (_name, role, readonly, reason) => {
  role()
  render(view({ readonly }))
  const button = retryButton((await rows())[0]!)
  expect(button.getAttribute('aria-disabled') === 'true' || (button as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(button)
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.focus(button)
  fireEvent.mouseEnter(button)
  await waitFor(() => expect(document.body.textContent).toContain(reason))
})

it('管理者は押せる', async () => {
  verifiedStaffRole('admin')
  render(view())
  expect(await openConfirm()).toBeTruthy()
})

const noticeOf = (eventId: string, kind: 'refused' | 'unknown', extra: Partial<AffiliateApprovalNotice> = {}): AffiliateApprovalNotice =>
  ({ eventId, affiliateName: '佐藤花子', amount: 800, occurredAt: '2026-10-05T03:00:00.000Z', kind, friendName: null, place: 'other', ...extra })
const withNotices = (items: AffiliateUnsyncedReward[], notices: AffiliateApprovalNotice[], count = notices.length) =>
  json({ success: true, data: { count: items.length, unfixableCount: 0, items, notices: { count, items: notices } } })
const noticeRows = async () => within(await screen.findByRole('list', { name: 'LINEの知らせが済んでいない成果' })).getAllByRole('listitem')

it('断られた知らせはもう一度送れて、届いたか分からない知らせは、確かめるよう伝えてボタンを出さない', async () => {
  server.list = () => withNotices([], [noticeOf('n-1', 'refused'), noticeOf('n-2', 'unknown', { amount: null })], 5)
  server.retry = () => { server.list = () => withNotices([], [noticeOf('n-2', 'unknown')]); return json({ success: true, data: { eventId: 'n-1' } }) }
  render(view({ show: 'notices' }))
  const shown = await noticeRows()
  expect(shown.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^佐藤花子・¥80010月5日（月）・LINEの知らせをまだ送れていません・別の店の成果残りの処理をやり直す$/),
    expect.stringMatching(/^佐藤花子10月5日（月）・LINEの知らせが届いたか分かりません・別の店の成果届いたか確かめてください$/),
  ])
  expect(within(shown[1]!).queryByRole('button')).toBeNull()
  expect(screen.getByText('5件中 1〜5件')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/反映は終わりました|締めを止めません/)
  fireEvent.click(retryButton(shown[0]!))
  const dialog = await screen.findByRole('dialog', { name: '残りの処理をやり直しますか？' })
  expect(dialog.textContent).toContain('LINEの知らせだけを、もう一度送ります。')
  expect(dialog.textContent).not.toContain('マイル')
  await send(dialog)
  expect(server.retries).toEqual([['POST', '/api/affiliate-settlements/unsynced-rewards/n-1/retry', { lineAccountId: 'acc-1' }]])
  await waitFor(async () => expect(await noticeRows()).toHaveLength(1))
})

it('届いたか分からない知らせがある時だけ、確かめ方を1文で添える', async () => {
  const howTo = '届いたか分からない知らせは、紹介者に届いたかを直接聞いて確かめてください。'
  server.list = () => withNotices([], [noticeOf('n-1', 'refused'), noticeOf('n-2', 'unknown')])
  const shown = render(view({ show: 'notices' }))
  await noticeRows()
  expect(screen.getAllByText(howTo)).toHaveLength(1)
  shown.unmount()
  server.list = () => withNotices([], [noticeOf('n-1', 'refused')])
  render(view({ show: 'notices' }))
  await noticeRows()
  expect(screen.queryByText(howTo)).toBeNull()
})

it('送り直せない知らせや直せない成果が20件続いても、次のページで残りを見られる。2つの一覧は別々に動く', async () => {
  const answer = (notices: { page: number; items: AffiliateApprovalNotice[] }) =>
    json({ success: true, data: { count: 21, unfixableCount: 20, page: 1, items: [item('a', { fixable: false })], notices: { count: 21, ...notices } } })
  server.list = () => answer({ page: 1, items: [noticeOf('n-a', 'unknown')] })
  render(view())
  await noticeRows()
  server.list = () => answer({ page: 2, items: [noticeOf('n-b', 'refused', { affiliateName: '二枚目' })] })
  const pager = screen.getByRole('navigation', { name: 'LINEの知らせのページ送り' })
  fireEvent.click(within(pager).getByRole('button', { name: '次のページ' }))
  await screen.findByText(/二枚目/)
  expect(server.pages).toEqual(['1/1', '1/2'])
  expect(screen.getByText('21件中 21〜21件')).toBeTruthy()
  expect(server.retries).toEqual([])
  fireEvent.click(within(screen.getByRole('navigation', { name: '反映が終わっていない成果のページ送り' })).getByRole('button', { name: '次のページ' }))
  await waitFor(() => expect(server.pages).toEqual(['1/1', '1/2', '2/2']))
})

it.each([['知らせ', 422, 'REWARD_NOTICE_REFUSED', /残りの処理が、まだ全部は終わっていません。/], ['ほかの断り', 409, 'VERSION_CONFLICT', /保存できませんでした。もう一度お試しください。/]])('サーバーの文が英語の時（%s）は、そのまま出さず日本語で案内する', async (_name, status, code, text) => {
  server.retry = refuse(status, code, 'Not finished')
  render(view())
  await send(await openConfirm())
  await screen.findByText(text, { selector: '[role=alert], [role=status] *, p' })
  expect(document.body.textContent).not.toMatch(/Not finished|API error/)
})

it('締めを止める成果と並ぶ時は、知らせは締めを止めないと伝える。締めの窓では知らせを出さない', async () => {
  server.list = () => withNotices([item('ev-1')], [noticeOf('n-1', 'refused')])
  const ui = render(view())
  expect(await noticeRows()).toHaveLength(1)
  expect(screen.getByText('下の知らせは、締めを止めません。')).toBeTruthy()
  ui.rerender(view({ show: 'rewards' }))
  expect(screen.queryByRole('list', { name: 'LINEの知らせが済んでいない成果' })).toBeNull()
  expect(await rows()).toHaveLength(1)
})

it.each(['REFUSED', 'SENDING', 'UNKNOWN'])('知らせだけが済まない時（%s）は、終わったと言わず、一覧が消えても残る知らせで伝える', async (code) => {
  const text = '報酬の記録とマイルは済んでいます。LINEの知らせの案内。'
  server.retry = () => { server.list = () => list([]); return refuse(422, `REWARD_NOTICE_${code}`, text)() }
  const ui = render(view())
  await send(await openConfirm())
  await screen.findByText(text)
  ui.rerender(<ToastHost />)
  expect(screen.getByText(text)).toBeTruthy()
  expect(screen.queryByText(/処理が終わりました/)).toBeNull()
})

it('遅れて届いた前の読み取りや、前の店の一覧で、今の一覧を上書きしない', async () => {
  const waits: Array<(response: Response) => void> = []
  server.list = () => new Promise<Response>((resolve) => { waits.push(resolve) })
  const ui = render(view({ refreshKey: 1 }))
  await waitFor(() => expect(waits).toHaveLength(1))
  ui.rerender(view({ refreshKey: 2 }))
  await waitFor(() => expect(waits).toHaveLength(2))
  await act(async () => { waits[1]!(list([item('new', { affiliateName: '新しい人' })])) })
  await act(async () => { waits[0]!(list([item('old', { affiliateName: '古い人' })])) })
  expect((await rows())[0]!.textContent).toContain('新しい人')
  ui.rerender(view({ accountId: 'acc-2' }))
  await waitFor(() => expect(waits).toHaveLength(3))
  expect(document.body.textContent).not.toContain('新しい人')
  expect(server.reads).toEqual(['acc-1', 'acc-1', 'acc-2'])
})
