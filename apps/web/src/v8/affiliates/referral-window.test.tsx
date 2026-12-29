// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ send: vi.fn(), list: vi.fn(), toast: vi.fn(), lifecycle: 'active' }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: async () => ({ success: true, data: [{ id: 'store-b', name: '店B' }] }) }))
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: (...args: unknown[]) => calls.toast(...args) }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, affiliates: { ...actual.api.affiliates,
    archiveImpact: async () => ({ success: true, data: { activeLinks: 1, unsettledReward: 0, pendingConversions: 0, lifecycle: calls.lifecycle } }),
    get: async () => ({ success: true, data: { lineAccountId: 'store-b' } }),
    archive: calls.send, update: calls.send, list: calls.list,
  } } }
})
import { AffiliateArchiveDialog } from './dialogs'
import { AffiliateResumeDialog } from './referral-change'
import { resetReferralMarks, type ReferralKind } from './referral-marks'

const person = { id: 'p1', name: '紹介者' }
const LABEL = { pause: '紹介を止める', archive: 'アーカイブする', resume: '紹介を再開する' } as const
const KINDS: ReferralKind[] = ['pause', 'archive', 'resume']
/** 送る前と同じ状態の一覧。 */
const unchanged = (kind: ReferralKind) => ({ success: true, data: [{ ...person, isActive: kind !== 'resume' }] })

beforeEach(() => { calls.lifecycle = 'active'; calls.send.mockReset(); calls.toast.mockReset(); calls.list.mockReset() })
afterEach(() => { cleanup(); resetReferralMarks(); vi.useRealTimers() })

function openWindow(kind: ReferralKind) {
  const onClose = vi.fn(), onChanged = vi.fn()
  const Window = kind === 'resume' ? AffiliateResumeDialog : AffiliateArchiveDialog
  const element = (target: typeof person | null, accountId: string) =>
    <Window target={target} accountId={accountId} readonly={false} onClose={onClose} onChanged={onChanged} />
  const view = render(element(person, 'store-a'))
  const button = () => screen.getByRole('button', { name: LABEL[kind] }) as HTMLButtonElement
  /** アーカイブは、選んで名前を打った形まで進める。 */
  const fill = async () => {
    if (kind !== 'archive') return
    fireEvent.click(await screen.findByRole('radio', { name: /このままアーカイブする/ }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: person.name } })
  }
  const send = async () => {
    await fill()
    await waitFor(() => expect(button().disabled).toBe(false))
    fireEvent.click(button())
    expect(calls.send).toHaveBeenCalledTimes(1)
  }
  const reopen = async (accountId = 'store-a') => {
    view.rerender(element(null, accountId))
    view.rerender(element(person, accountId))
    if (kind !== 'resume') await screen.findByRole('radio', { name: /このままアーカイブする/ })
    await fill()
  }
  return { button, send, reopen, onClose, onChanged }
}

describe.each(KINDS)('印を持つのは窓ではなく紹介者（%s）', (kind) => {
  it('店 A で返事を待つ間に所属する店 B へ切り替えても送れず、分からない時は所属する店の一覧で確かめる', async () => {
    let fail!: (cause: Error) => void
    calls.send.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    calls.list.mockResolvedValue(unchanged(kind))
    const opened = openWindow(kind)
    await opened.send()
    await opened.reopen('store-b')
    await screen.findByText(/前の操作の返事を待っています/)
    expect(opened.button().disabled).toBe(true)
    fireEvent.click(opened.button())
    expect(calls.send).toHaveBeenCalledTimes(1)
    await act(async () => { fail(new TypeError('Failed to fetch')) })
    await waitFor(() => expect(opened.button().disabled).toBe(false))
    expect(calls.list.mock.calls).toEqual([['store-b']])
    expect(screen.getByText(/もう一度押すと/)).toBeTruthy()
  })

  it('店 A を選んだまま確かめる時は、所属する店が分かっていればその店の一覧を読む', async () => {
    calls.send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    calls.list.mockResolvedValue(unchanged(kind))
    const opened = openWindow(kind)
    await opened.send()
    await screen.findByText(/もう一度押すと/)
    /* 再開は、いま出ている一覧の行から開くので、その一覧の店を読む。 */
    expect(calls.list.mock.calls).toEqual([[kind === 'resume' ? 'store-a' : 'store-b']])
  })

  it('返事を待つ間にもう一度開いた窓は、できたと返れば閉じる', async () => {
    let answer!: (value: unknown) => void
    calls.send.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const opened = openWindow(kind)
    await opened.send()
    await opened.reopen()
    await act(async () => { answer({ success: true }) })
    expect(opened.onClose).toHaveBeenCalledTimes(1)
    expect(opened.onChanged).toHaveBeenCalledTimes(1)
    expect(calls.toast).toHaveBeenCalledTimes(1)
    expect(calls.list).not.toHaveBeenCalled()
  })

  it('確かめの途中で閉じて開き直しても二重に読まず、読めなければ読み直しを押せて、分かれば押せる', async () => {
    let fail!: (cause: Error) => void
    calls.send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    calls.list.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    const opened = openWindow(kind)
    await opened.send()
    await waitFor(() => expect(calls.list).toHaveBeenCalledTimes(1))
    await opened.reopen()
    expect((screen.getByRole('button', { name: /読み直しています/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.list).toHaveBeenCalledTimes(1)
    await act(async () => { fail(new TypeError('Failed to fetch')) })
    const reload = await screen.findByRole('button', { name: '一覧を読み直す' }) as HTMLButtonElement
    expect(reload.disabled).toBe(false)
    expect(screen.getByText(/一覧も読み直せませんでした/)).toBeTruthy()
    expect(opened.button().disabled).toBe(true)
    expect(calls.toast).not.toHaveBeenCalled()
    calls.list.mockResolvedValueOnce(unchanged(kind))
    fireEvent.click(reload)
    await waitFor(() => expect(opened.button().disabled).toBe(false))
    expect(calls.send).toHaveBeenCalledTimes(1)
  })

  it('確かめの途中で閉じてもう一度開いた窓は、済んでいたと分かれば閉じて1回だけ知らせる', async () => {
    let answer!: (value: unknown) => void
    calls.send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    calls.list.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const opened = openWindow(kind)
    await opened.send()
    await waitFor(() => expect(calls.list).toHaveBeenCalledTimes(1))
    await opened.reopen()
    calls.lifecycle = 'archived'
    await act(async () => { answer({ success: true, data: [{ ...person, isActive: kind === 'resume' }] }) })
    await waitFor(() => expect(opened.onClose).toHaveBeenCalledTimes(1))
    expect(calls.toast).toHaveBeenCalledTimes(1)
    expect(calls.toast.mock.calls[0]![0]).toContain('一覧を読み直しました')
  })
})

it('一覧の返事が来ないままなら時間切れにして、読み直しを押せる', async () => {
  calls.send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  calls.list.mockImplementation(() => new Promise(() => {}))
  const opened = openWindow('resume')
  vi.useFakeTimers()
  fireEvent.click(opened.button())
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect((screen.getByRole('button', { name: /読み直しています/ }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
  expect((screen.getByRole('button', { name: '一覧を読み直す' }) as HTMLButtonElement).disabled).toBe(false)
  expect(opened.button().disabled).toBe(true)
})
