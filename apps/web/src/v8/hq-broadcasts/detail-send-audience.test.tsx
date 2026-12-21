// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ get: vi.fn(), approval: vi.fn(), preview: vi.fn(), preflight: vi.fn(), send: vi.fn() }))
const route = vi.hoisted(() => ({ id: 'run-1' }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams({ id: route.id }), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('next/link', () => ({ default: ({ children, href }: React.ComponentProps<'a'>) => <a href={href}>{children}</a> }))
vi.mock('@/lib/staff-role', () => ({ useTenantWideAccess: () => true, useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/hq-broadcasts-api', () => ({ hqBroadcastsApi: {
  get: (...args: unknown[]) => net.get(...args), approval: (...args: unknown[]) => net.approval(...args),
  approvalCandidates: async () => ({ success: true, data: [] }), activity: async () => ({ success: true, data: [] }),
  preflight: (...args: unknown[]) => net.preflight(...args), send: (...args: unknown[]) => net.send(...args),
} }))
vi.mock('@/lib/api/helpers/gap1', () => ({ chatSafetyApi: { hqSendPreview: (...args: unknown[]) => net.preview(...args) } }))
import HqBroadcastDetail from './detail'
import { ApiError } from '@/lib/api'

const targets = ['a', 'b'].map((accountId, i) => ({ accountId, accountName: `見本店${accountId}`, audienceCount: i ? 7 : 5,
  remaining: 100, connected: true, paused: false, blockedReasons: [], excluded: false, status: 'prepared', version: 1,
  successCount: 0, totalCount: null, openedCount: null, clickedCount: null, reactionCount: null, retryableCount: 0, stopped: false, failureReasons: [], broadcastId: null }))
const run = (id = 'run-1') => ({ id, title: '見本の一括配信', status: 'prepared', version: 2, scheduledAt: null, targets,
  input: { title: '見本の一括配信', messageType: 'text', messageContent: '見本の本文', audience: { kind: 'all' }, accountIds: ['a', 'b'], accountTagIds: [], excludedAccountIds: [], requestId: id, scheduledAt: null } })
const excluded = { blocked: 0, optedOut: 0, duplicate: 0 }
const preview = () => ({ recipients: 12, excluded, purpose: 'marketing', scheduledAt: null, quietHoursShiftTo: null,
  needsApproval: false, firstText: '見本の本文', sender: null, expectedVersion: 2,
  perAccount: [{ accountId: 'a', recipients: 5, recipientToken: 'a'.repeat(64), excluded }, { accountId: 'b', recipients: 7, recipientToken: 'b'.repeat(64), excluded }] })
function approval(kind: 'none' | 'approved' | 'single') {
  return { gate: { required: kind !== 'none', singleOperator: kind === 'single', recipientCount: 12, threshold: 1, operatorCount: kind === 'single' ? 1 : 2 },
    approval: { status: kind === 'approved' ? 'approved' : 'none', confirmedCount: kind === 'approved' ? 12 : null, requestedByStaffId: null, requestedAt: null, approverStaffId: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, note: null },
    viewer: { isApprover: false, canApprove: false, isRequester: false } }
}
beforeEach(() => {
  vi.resetAllMocks(); route.id = 'run-1'
  net.get.mockImplementation(async (id: string) => ({ success: true, data: run(id) }))
  net.approval.mockResolvedValue({ success: true, data: approval('none') })
  net.preview.mockResolvedValue({ success: true, data: preview() })
  net.preflight.mockResolvedValue({ success: true, data: targets })
  net.send.mockResolvedValue({ success: true, data: run() })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
async function openSend() {
  fireEvent.click(await screen.findByRole('button', { name: '2店に送る' }))
  return screen.findByRole('dialog', { name: '2店に送ります' })
}

it.each(['none', 'approved', 'single'] as const)('%sでも確認した各店の人数と相手の印を送信へ渡す', async kind => {
  net.approval.mockResolvedValue({ success: true, data: approval(kind) })
  render(<HqBroadcastDetail />)
  const dialog = await openSend()
  if (kind === 'single') fireEvent.change(await within(dialog).findByLabelText('人数を入れる'), { target: { value: '12' } })
  const send = within(dialog).getByRole('button', { name: '送る', exact: true })
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(send)
  await waitFor(() => expect(net.send).toHaveBeenCalledWith('run-1', 2, kind === 'single' ? 12 : undefined, [
    { accountId: 'a', recipientCount: 5, recipientToken: 'a'.repeat(64) },
    { accountId: 'b', recipientCount: 7, recipientToken: 'b'.repeat(64) },
  ]))
})

it('送る相手の読み込み中は送信せず、人数を0人として扱わない', async () => {
  let finish!: (value: { success: true; data: ReturnType<typeof preview> }) => void
  net.preview.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  render(<HqBroadcastDetail />)
  const dialog = await openSend()
  await waitFor(() => expect(net.preview).toHaveBeenCalledWith('run-1'))
  const send = within(dialog).queryByRole('button', { name: '送る', exact: true }) as HTMLButtonElement | null
  expect(send === null || send.disabled).toBe(true)
  expect(dialog.textContent).toContain('人数を確認しています')
  expect(net.send).not.toHaveBeenCalled()
  await act(async () => { finish({ success: true, data: preview() }) })
  await waitFor(() => expect((within(dialog).getByRole('button', { name: '送る', exact: true }) as HTMLButtonElement).disabled).toBe(false))
})

it.each(['失敗応答', '取得失敗', '版違い', '店の不足', '店の重複', '合計不一致', '相手の印なし'] as const)('%sでは送らず、確認失敗を示す', async failure => {
  const data = preview()
  if (failure === '失敗応答') net.preview.mockResolvedValue({ success: false })
  else if (failure === '取得失敗') net.preview.mockRejectedValue(new Error('unavailable'))
  else {
    if (failure === '版違い') data.expectedVersion = 3
    if (failure === '店の不足') data.perAccount.pop()
    if (failure === '店の重複') data.perAccount[1].accountId = 'a'
    if (failure === '合計不一致') data.recipients = 13
    if (failure === '相手の印なし') data.perAccount[0].recipientToken = ''
    net.preview.mockResolvedValue({ success: true, data })
  }
  render(<HqBroadcastDetail />)
  const dialog = await openSend()
  await within(dialog).findByText('送る相手を確認できませんでした。閉じてもう一度お試しください。')
  const send = within(dialog).queryByRole('button', { name: '送る', exact: true }) as HTMLButtonElement | null
  expect(send === null || send.disabled).toBe(true)
  expect(net.send).not.toHaveBeenCalled()
  expect(net.preflight).not.toHaveBeenCalled()
})

it('閉じた確認の遅い返事を使わず、開き直して確認した相手を送る', async () => {
  let finishOld!: (value: { success: true; data: ReturnType<typeof preview> }) => void
  net.preview.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
  render(<HqBroadcastDetail />)
  let dialog = await openSend()
  await waitFor(() => expect(finishOld).toBeTypeOf('function'))
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
  const next = preview()
  next.perAccount[0].recipientToken = 'c'.repeat(64)
  net.preview.mockResolvedValue({ success: true, data: next })
  dialog = await openSend()
  await waitFor(() => expect(net.preview).toHaveBeenCalledTimes(2))
  await act(async () => { finishOld({ success: true, data: preview() }) })
  const send = within(dialog).getByRole('button', { name: '送る', exact: true })
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(send)
  await waitFor(() => expect(net.send).toHaveBeenCalledWith('run-1', 2, undefined, [
    { accountId: 'a', recipientCount: 5, recipientToken: 'c'.repeat(64) },
    { accountId: 'b', recipientCount: 7, recipientToken: 'b'.repeat(64) },
  ]))
})

it.each(['unmount', 'navigate'] as const)('送信直前の確認中に%sしたら、古い送信処理を続けない', async action => {
  let finishPreflight!: (value: { success: true; data: typeof targets }) => void
  net.preflight.mockImplementation(() => new Promise(resolve => { finishPreflight = resolve }))
  const { rerender, unmount } = render(<HqBroadcastDetail />)
  const dialog = await openSend()
  const send = await within(dialog).findByRole('button', { name: '送る', exact: true })
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(send)
  await waitFor(() => expect(finishPreflight).toBeTypeOf('function'))
  if (action === 'navigate') { route.id = 'run-2'; rerender(<HqBroadcastDetail />); await screen.findByRole('button', { name: '2店に送る' }) }
  else unmount()
  await act(async () => { finishPreflight({ success: true, data: targets }) })
  expect(net.send).not.toHaveBeenCalled()
})

it('1人運用でも新しく確認した人数を入力し、その内訳と同じ人数を送る', async () => {
  net.approval.mockResolvedValue({ success: true, data: approval('single') })
  const data = preview(); data.recipients = 13; data.perAccount[0].recipients = 6
  net.preview.mockResolvedValue({ success: true, data })
  render(<HqBroadcastDetail />)
  const dialog = await openSend()
  const count = await within(dialog).findByLabelText('人数を入れる')
  expect(dialog.textContent).toContain('13 人に送ります')
  fireEvent.change(count, { target: { value: '13' } })
  const send = within(dialog).getByRole('button', { name: '送る', exact: true })
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(send)
  await waitFor(() => expect(net.send).toHaveBeenCalledWith('run-1', 2, 13, [
    { accountId: 'a', recipientCount: 6, recipientToken: 'a'.repeat(64) },
    { accountId: 'b', recipientCount: 7, recipientToken: 'b'.repeat(64) },
  ]))
})


it('確認を開いた後に版が変わったら、同じ人数でも閉じ直すまで送らない', async () => {
  let refresh!: () => void
  const original = globalThis.setInterval
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay: number, ...args: unknown[]) => {
    if (delay === 15_000) { refresh = callback; return 1 }
    return original(callback, delay, ...args)
  }) as typeof setInterval)
  const initial = run(); initial.targets = targets.map(target => ({ ...target, status: 'scheduled' }))
  net.get.mockResolvedValueOnce({ success: true, data: initial })
  render(<HqBroadcastDetail />)
  const dialog = await openSend()
  await within(dialog).findByRole('button', { name: '送る', exact: true })
  const updated = { ...initial, version: 3 }
  net.get.mockResolvedValue({ success: true, data: updated })
  net.preview.mockResolvedValue({ success: true, data: { ...preview(), expectedVersion: 3 } })
  await act(async () => { refresh() })
  await within(dialog).findByText('送る相手を確認できませんでした。閉じてもう一度お試しください。')
  expect(net.preview).toHaveBeenCalledTimes(1)
  const send = within(dialog).queryByRole('button', { name: '送る', exact: true }) as HTMLButtonElement | null
  expect(send === null || send.disabled).toBe(true)
  expect(net.send).not.toHaveBeenCalled()
})


it('同じ配信の古い読込応答で、新しく確認する版を巻き戻さない', async () => {
  let refresh!: () => void
  const original = globalThis.setInterval
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay: number, ...args: unknown[]) => {
    if (delay === 15_000) { refresh = callback; return 1 }
    return original(callback, delay, ...args)
  }) as typeof setInterval)
  const initial = run(); initial.targets = targets.map(target => ({ ...target, status: 'scheduled' }))
  net.get.mockResolvedValueOnce({ success: true, data: initial })
  render(<HqBroadcastDetail />)
  await screen.findByRole('button', { name: '2店に送る' })
  let finishOld!: (value: unknown) => void
  let finishNew!: (value: unknown) => void
  net.get.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve }))
  await act(async () => { refresh(); refresh() })
  await act(async () => { finishNew({ success: true, data: { ...initial, version: 3 } }) })
  await act(async () => { finishOld({ success: true, data: initial }) })
  net.preview.mockResolvedValue({ success: true, data: { ...preview(), expectedVersion: 3 } })
  const dialog = await openSend()
  const send = await within(dialog).findByRole('button', { name: '送る', exact: true })
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(send)
  await waitFor(() => expect(net.send).toHaveBeenCalledWith('run-1', 3, undefined, expect.any(Array)))
})


it('確認後に相手が変わって送信を拒まれたら、確認した印を維持して自動再送しない', async () => {
  net.send.mockRejectedValue(new ApiError(409, '送る相手が変わりました。確認し直してください。'))
  render(<HqBroadcastDetail />)
  const dialog = await openSend()
  const send = await within(dialog).findByRole('button', { name: '送る', exact: true })
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(send)
  await within(dialog).findByText(/送る相手が変わりました。確認し直してください。/)
  expect(net.send).toHaveBeenCalledTimes(1)
  expect(net.preview).toHaveBeenCalledTimes(1)
  expect(net.send.mock.calls[0][3]).toEqual([
    { accountId: 'a', recipientCount: 5, recipientToken: 'a'.repeat(64) },
    { accountId: 'b', recipientCount: 7, recipientToken: 'b'.repeat(64) },
  ])
})
