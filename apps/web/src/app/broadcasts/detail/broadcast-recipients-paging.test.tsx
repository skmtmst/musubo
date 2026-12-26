// @vitest-environment happy-dom
/*
 * 監査 ROOT29/30/31：宛先のタブの続き・CSV・絞り込みの世代・再送の知らせ。
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const fixture = vi.hoisted(() => {
  const scope = (includeStopped: boolean) => ({ before: '2026-01-01T00:00:00.000Z', includeStopped, expectedCount: 1, token: 't' })
  const snapshot = {
    version: 1, retryableCount: 1, inactiveAccountCount: 0, outOfScopeUnsentCount: 0,
    retryBreakdown: { rateLimited: 1, stopped: 0, interpolation: 0, coupon: 0, unsent: 0 },
    retryScopes: { all: scope(true), withoutStopped: scope(false) },
  }
  return { role: 'owner' as string | null, recipients: vi.fn(), retryFailed: vi.fn(), retryScope: vi.fn(async () => ({ success: true, data: snapshot })) }
})
vi.mock('@/lib/staff-role', async original => ({ ...(await original<object>()), useStaffRole: () => fixture.role }))
vi.mock('@/lib/api', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: { broadcasts: { recipients: fixture.recipients, retryFailed: fixture.retryFailed, retryScope: fixture.retryScope } } } ))

/** 再送の窓を開き、送り直す人数を読み終えるまで待つ。 */
async function openRetry() {
  await act(async () => { screen.getByRole('button', { name: /件を再送/ }).click() })
  await screen.findByText(/送り直せる 1人へ/)
}

import BroadcastRecipients, { RECIPIENT_CSV_MAX_PAGES } from './broadcast-recipients'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const SUMMARY = {
  sent: 2, failedTemporary: 1, failedPermanent: 0, unknown: 0, inFlight: 0,
  pending: 0, total: 3, retryableCount: 1,
}
const row = (name: string) => ({
  friendId: `id-${name}`, displayName: name, lineAccountId: 'a', group: 'delivered', label: '届いた',
  detail: '', retryable: false, lineRequestId: null, errorCode: null, dispatchedAt: null, settledAt: null,
})
const page = (names: string[], nextCursor: string | null) => ({
  success: true,
  data: { rows: names.map(row), summary: SUMMARY, aggregateOnly: false, aggregateReason: null, legacySuccessCount: null },
  pagination: { nextCursor },
})

describe('宛先のタブの続き（ROOT29）', () => {
  it('最初の50件のあとに続きがあれば「続きを読み込む」で足す', async () => {
    fixture.recipients
      .mockResolvedValueOnce(page(['一人目'], 'c2'))
      .mockResolvedValueOnce(page(['二人目'], null))
    render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    await waitFor(() => expect(screen.getByText('一人目')).toBeTruthy())
    await act(async () => { screen.getByRole('button', { name: '続きを読み込む' }).click() })
    await waitFor(() => expect(screen.getByText('二人目')).toBeTruthy())
    expect(fixture.recipients.mock.calls[1][1]).toMatchObject({ cursor: 'c2' })
    expect(screen.queryByRole('button', { name: '続きを読み込む' })).toBeNull()
  })

  it('CSV は続きが残ったまま打ち切ったら書き出さずに知らせる', async () => {
    const created = vi.fn(() => 'blob:x')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: () => undefined }))
    fixture.recipients.mockResolvedValue(page(['一人目'], 'more'))
    render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    await waitFor(() => expect(screen.getByText('一人目')).toBeTruthy())
    await act(async () => { screen.getByRole('button', { name: 'CSVに書き出す' }).click() })
    await waitFor(() => expect(screen.getByText(/CSVに書き出せませんでした/)).toBeTruthy())
    expect(created).not.toHaveBeenCalled()
    expect(fixture.recipients.mock.calls.length).toBe(1 + RECIPIENT_CSV_MAX_PAGES)
  })
})

describe('絞り込みの世代と再送の知らせ（ROOT30/31）', () => {
  it('再送の成功の知らせは、読み直しのあとも残る', async () => {
    fixture.recipients.mockResolvedValue(page(['一人目'], null))
    fixture.retryFailed.mockResolvedValue({ success: true, retryTargets: 1 })
    render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    await waitFor(() => expect(screen.getByText('一人目')).toBeTruthy())
    await openRetry()
    await act(async () => { screen.getByRole('button', { name: '再送する', exact: true }).click() })
    await waitFor(() => expect(screen.getByText('1人に送り直しを始めました。')).toBeTruthy())
  })

  it('前の配信の遅い応答で、今の配信の宛先を上書きしない', async () => {
    let resolveOld: (value: unknown) => void = () => undefined
    fixture.recipients
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce(page(['今の配信の人'], null))
    const view = render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    view.rerender(<BroadcastRecipients broadcastId="b2" total={2} version={1} />)
    await waitFor(() => expect(screen.getByText('今の配信の人')).toBeTruthy())
    await act(async () => { resolveOld(page(['前の配信の人'], null)) })
    expect(screen.queryByText('前の配信の人')).toBeNull()
    expect(screen.getByText('今の配信の人')).toBeTruthy()
  })
})

/*
 * 「続きを読み込む」の通信中に絞り込みを変えると、新しい一覧の読込が古い続きを捨てる。
 * そのとき「読み込み中」を戻さないと、新しい一覧の続きのボタンが押せないまま残る。
 * 古い続きの応答（成功・失敗とも）は新しい一覧へ入れない。
 */
describe('続きの通信中に絞り込みを変える（ROOT29〜31 の追加確認）', () => {
  type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  const chooseFilter = async (label: string) => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '宛先の絞り込み' })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('option', { name: label })).getByRole('button')) })
  }
  const moreButton = () => screen.getByRole('button', { name: /^(続きを読み込む|読み込み中…)$/ }) as HTMLButtonElement

  for (const outcome of ['成功', '失敗'] as const) {
    it(`A の続きが遅れて${outcome}しても、B の一覧に入らず、B の続きを押せる`, async () => {
      let pendingA: Pending = { resolve: () => undefined, reject: () => undefined }
      fixture.recipients.mockImplementation((_id: string, query: { result: string; cursor?: string }) => {
        if (query.result === 'all' && !query.cursor) return Promise.resolve(page(['Aの一人目'], 'a2'))
        if (query.result === 'all' && query.cursor === 'a2') return new Promise((resolve, reject) => { pendingA = { resolve, reject } })
        if (query.result === 'delivered' && !query.cursor) return Promise.resolve(page(['Bの一人目'], 'b2'))
        if (query.result === 'delivered' && query.cursor === 'b2') return Promise.resolve(page(['Bの二人目'], null))
        return Promise.reject(new Error(`想定外: ${JSON.stringify(query)}`))
      })
      render(<BroadcastRecipients broadcastId="b1" total={3} version={1} />)
      await waitFor(() => expect(screen.getByText('Aの一人目')).toBeTruthy())
      await act(async () => { moreButton().click() })
      expect(moreButton().disabled).toBe(true)

      await chooseFilter('LINEが受け付けました')
      await waitFor(() => expect(screen.getByText('Bの一人目')).toBeTruthy())
      expect(moreButton().disabled).toBe(false)

      await act(async () => {
        if (outcome === '成功') pendingA.resolve(page(['Aの二人目'], 'a3'))
        else pendingA.reject(new Error('down'))
      })
      expect(screen.queryByText('Aの二人目')).toBeNull()
      expect(screen.queryByText(/続きを読み込めませんでした/)).toBeNull()
      expect(moreButton().disabled).toBe(false)

      await act(async () => { moreButton().click() })
      await waitFor(() => expect(screen.getByText('Bの二人目')).toBeTruthy())
      expect(fixture.recipients.mock.calls.at(-1)?.[1]).toMatchObject({ result: 'delivered', cursor: 'b2' })
      expect(screen.queryByRole('button', { name: '続きを読み込む' })).toBeNull()
    })
  }

  it('続きの通信中に再送して読み直しても、続きのボタンが押せる', async () => {
    let pendingMore: Pending = { resolve: () => undefined, reject: () => undefined }
    let firstPages = 0
    fixture.recipients.mockImplementation((_id: string, query: { cursor?: string }) => {
      if (!query.cursor) {
        firstPages += 1
        return Promise.resolve(page([firstPages === 1 ? '読み直し前の人' : '読み直し後の人'], 'c2'))
      }
      if (firstPages === 1) return new Promise((resolve, reject) => { pendingMore = { resolve, reject } })
      return Promise.resolve(page(['続きの人'], null))
    })
    fixture.retryFailed.mockResolvedValue({ success: true, retryTargets: 1 })
    render(<BroadcastRecipients broadcastId="b1" total={3} version={1} />)
    await waitFor(() => expect(screen.getByText('読み直し前の人')).toBeTruthy())
    await act(async () => { moreButton().click() })
    expect(moreButton().disabled).toBe(true)

    await openRetry()
    await act(async () => { screen.getByRole('button', { name: '再送する', exact: true }).click() })
    await waitFor(() => expect(screen.getByText('読み直し後の人')).toBeTruthy())
    expect(screen.getByText('1人に送り直しを始めました。')).toBeTruthy()
    expect(moreButton().disabled).toBe(false)

    await act(async () => { pendingMore.resolve(page(['古い続きの人'], null)) })
    expect(screen.queryByText('古い続きの人')).toBeNull()
    await act(async () => { moreButton().click() })
    await waitFor(() => expect(screen.getByText('続きの人')).toBeTruthy())
  })
})

it('再送は確認窓で確定するまで送らず、取り消しでも送らない',async()=>{
 fixture.recipients.mockResolvedValue(page(['一人目'],null))
 fixture.retryFailed.mockResolvedValue({success:true,retryTargets:1})
 render(<BroadcastRecipients broadcastId="b1" total={2} version={1}/>)
 await screen.findByText('一人目')
 await act(async()=>{screen.getByRole('button',{name:/件を再送/}).click()})
 expect(fixture.retryFailed).not.toHaveBeenCalled()
 expect(screen.getByRole('dialog',{name:'失敗した人へ再送しますか？'})).toBeTruthy()
 await act(async()=>{screen.getByRole('button',{name:'キャンセル',exact:true}).click()})
 expect(fixture.retryFailed).not.toHaveBeenCalled()
})
it('再送が失敗した理由は確認窓の中に出る',async()=>{
 fixture.recipients.mockResolvedValue(page(['一人目'],null))
 fixture.retryFailed.mockResolvedValue({success:false,error:'版が変わりました'})
 render(<BroadcastRecipients broadcastId="b1" total={2} version={1}/>)
 await screen.findByText('一人目')
 await openRetry()
 await act(async()=>{screen.getByRole('button',{name:'再送する',exact:true}).click()})
 expect(screen.getByRole('dialog').textContent).toContain('版が変わりました')
})

it('再送の権限が無い人には、再送のボタンを灰色にして理由を出し、押しても窓を開かず範囲も読まない', async () => {
  fixture.role='viewer'
  rememberStaffIdentity({ id: 's1', role: 'viewer' } as unknown as Parameters<typeof rememberStaffIdentity>[0])
  fixture.recipients.mockResolvedValue(page(['一人目'],null))
  try {
    render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    await screen.findByText('一人目')
    const button = screen.getByRole('button',{name:/件を再送/})
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.focus(button) })
    expect(document.body.textContent).toContain('閲覧のみのため変更できません')
    await act(async () => { fireEvent.click(button) })
    expect(screen.queryByRole('dialog',{name:'失敗した人へ再送しますか？'})).toBeNull()
    expect(fixture.retryScope).not.toHaveBeenCalled()
  } finally {fixture.role='owner'; forgetStaffIdentity()}
})

it('配信は閲覧のみで再送の操作鍵だけが残る担当者は再送範囲を読めない', async () => {
  fixture.role = 'staff'
  rememberStaffIdentity({ id: 's1', role: 'staff', permissionKeys: ['broadcast.job.retry'], permissionViewKeys: ['/broadcasts'] } as unknown as Parameters<typeof rememberStaffIdentity>[0])
  fixture.recipients.mockResolvedValue(page(['一人目'], null))
  try {
    render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    await screen.findByText('一人目')
    const button = screen.getByRole('button', { name: /件を再送/ })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(button) })
    expect(screen.queryByRole('dialog', { name: '失敗した人へ再送しますか？' })).toBeNull()
    expect(fixture.retryScope).not.toHaveBeenCalled()
  } finally { fixture.role = 'owner'; forgetStaffIdentity() }
})

it('配信の編集権限と再送の操作鍵の両方がある担当者は、再送の窓を開いて範囲を読む', async () => {
  fixture.role = 'staff'
  rememberStaffIdentity({ id: 's1', role: 'staff', permissionKeys: ['/broadcasts', 'broadcast.job.retry'], permissionViewKeys: ['/broadcasts'] } as unknown as Parameters<typeof rememberStaffIdentity>[0])
  fixture.recipients.mockResolvedValue(page(['一人目'], null))
  try {
    render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    await screen.findByText('一人目')
    const button = screen.getByRole('button', { name: /件を再送/ })
    expect(button.getAttribute('aria-disabled')).not.toBe('true')
    await act(async () => { fireEvent.click(button) })
    expect(fixture.retryScope).toHaveBeenCalledTimes(1)
  } finally { fixture.role = 'owner'; forgetStaffIdentity() }
})


it('配信の編集鍵だけの担当者も再送範囲を読めない', async () => {
  fixture.role = 'staff'
  rememberStaffIdentity({ id: 's1', role: 'staff', permissionKeys: ['/broadcasts'], permissionViewKeys: ['/broadcasts'] } as unknown as Parameters<typeof rememberStaffIdentity>[0])
  fixture.recipients.mockResolvedValue(page(['一人目'], null))
  try {
    render(<BroadcastRecipients broadcastId="b1" total={2} version={1} />)
    await screen.findByText('一人目')
    const button = screen.getByRole('button', { name: /件を再送/ })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(button) })
    expect(screen.queryByRole('dialog', { name: '失敗した人へ再送しますか？' })).toBeNull()
    expect(fixture.retryScope).not.toHaveBeenCalled()
  } finally { fixture.role = 'owner'; forgetStaffIdentity() }
})
