// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const calls = vi.hoisted(() => ({ archive: vi.fn(), list: vi.fn(), toast: vi.fn(), lifecycle: 'active', impact: vi.fn(), get: vi.fn(async () => ({ success: true, data: { lineAccountId: null as string | null } })) }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: async () => ({ success: true, data: [{ id: 'other', name: '店B' }] }) }))
vi.mock('@/components/shared/toast', async original => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: (...args: unknown[]) => calls.toast(...args) }))
vi.mock('@/lib/api', async original => {
 const actual = await original<typeof import('@/lib/api')>()
 return { ...actual, api: { ...actual.api, affiliates: { ...actual.api.affiliates,
  archiveImpact: () => calls.impact(), get: calls.get, archive: calls.archive, list: calls.list,
 } } }
})
import { AffiliateArchiveDialog } from './dialogs'
import { resetReferralMarks } from './referral-marks'
import { ApiError } from '@/lib/api'
const impact = async () => ({ success: true, data: { activeLinks: 1, unsettledReward: 0, pendingConversions: 0, lifecycle: calls.lifecycle } })
beforeEach(() => { calls.impact.mockReset().mockImplementation(impact) })
beforeEach(() => { calls.list.mockRejectedValue(new TypeError('Failed to fetch')) })
afterEach(() => { resetReferralMarks() })
afterEach(() => { cleanup(); calls.archive.mockReset(); calls.toast.mockReset(); calls.lifecycle = 'active'; calls.list.mockReset().mockRejectedValue(new TypeError('Failed to fetch')); calls.get.mockReset().mockResolvedValue({ success: true, data: { lineAccountId: null } }) })
it('紹介停止の確認に不明なアカウントと環境を示し、閉じた古い窓から実行しない', async () => {
 const props = { target: { id: 'p1', name: '紹介者' }, onClose: vi.fn(), onChanged: vi.fn() }
 const view = render(<AffiliateArchiveDialog {...props} />)
 const button = await screen.findByRole('button', { name: '紹介を止める' })
 await screen.findByText('LINEアカウント')
 expect(screen.getByText('不明')).toBeTruthy()
 expect(screen.getByText('環境')).toBeTruthy()
 await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
 const key = Object.keys(button).find(k => k.startsWith('__reactProps$'))!
 const old = (button as unknown as Record<string, { onClick: () => void }>)[key].onClick
 view.rerender(<AffiliateArchiveDialog {...props} target={null} />)
 view.rerender(<AffiliateArchiveDialog {...props} />)
 old()
 expect(calls.archive).not.toHaveBeenCalled()
})

it('選択中とは別の所属アカウントを表示し、その紹介者に操作を送る', async () => {
 calls.get.mockResolvedValue({ success: true, data: { lineAccountId: 'other' } })
 calls.archive.mockResolvedValue({ success: false, error: 'test' })
 render(<AffiliateArchiveDialog target={{ id: 'p1', name: '紹介者' }} accountId="a" onClose={vi.fn()} onChanged={vi.fn()} />)
 expect(await screen.findByText('店B')).toBeTruthy()
 const button = await screen.findByRole('button', { name: '紹介を止める' }) as HTMLButtonElement
 await waitFor(() => expect(button.disabled).toBe(false))
 fireEvent.click(button)
 expect(calls.archive).toHaveBeenCalledWith('p1', { mode: 'pause', confirmationName: undefined })
})

it('対象が替わった後に届いた前の対象の失敗で、読めた窓を失敗の表示に変えない', async () => {
 let fail!: (error: Error) => void
 calls.impact.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
 const props = { onClose: vi.fn(), onChanged: vi.fn() }
 const view = render(<AffiliateArchiveDialog {...props} target={{ id: 'p1', name: '前の人' }} />)
 view.rerender(<AffiliateArchiveDialog {...props} target={{ id: 'p2', name: '次の人' }} />)
 const button = await screen.findByRole('button', { name: '紹介を止める' }) as HTMLButtonElement
 await waitFor(() => expect(button.disabled).toBe(false))
 await act(async () => { fail(new Error('古い失敗')) })
 expect(button.disabled).toBe(false)
})

it('アカウントを切り替えて戻しても古い確認で操作しない', async () => {
 const props = { target: { id: 'p1', name: '紹介者' }, onClose: vi.fn(), onChanged: vi.fn() }
 const view = render(<AffiliateArchiveDialog {...props} accountId="a" />)
 const button = await screen.findByRole('button', { name: '紹介を止める' }) as HTMLButtonElement
 await waitFor(() => expect(button.disabled).toBe(false))
 view.rerender(<AffiliateArchiveDialog {...props} accountId="b" />)
 view.rerender(<AffiliateArchiveDialog {...props} accountId="a" />)
 expect(button.disabled).toBe(true)
 fireEvent.click(button)
 expect(calls.archive).not.toHaveBeenCalled()
})

it.each([
 ['通信の途切れ', () => new TypeError('Failed to fetch'), '紹介を止められたか確認できません', 1],
 ['サーバーの不調', () => new ApiError(503, '一時的な不調'), '紹介を止められたか確認できません', 1],
 ['断られた時', () => new ApiError(409, '承認待ちがあります'), '紹介を止められませんでした', 0],
])('%s は、止まったか分からないことと止められなかったことを分けて出す', async (_name, cause, message, reloads) => {
 const onChanged = vi.fn(), onClose = vi.fn()
 calls.archive.mockRejectedValue(cause())
 render(<AffiliateArchiveDialog target={{ id: 'p1', name: '紹介者' }} onClose={onClose} onChanged={onChanged} />)
 const button = await screen.findByRole('button', { name: '紹介を止める' }) as HTMLButtonElement
 await waitFor(() => expect(button.disabled).toBe(false))
 fireEvent.click(button)
 expect(await screen.findByText(new RegExp(message))).toBeTruthy()
 expect(onChanged).toHaveBeenCalledTimes(reloads)
 expect(onClose).not.toHaveBeenCalled()
})


it('停止の結果が読めない時は閉じるまで古い窓で二度送らない', async () => {
 calls.archive.mockRejectedValue(new TypeError('Failed to fetch'))
 render(<AffiliateArchiveDialog target={{ id: 'p1', name:'紹介者' }} onClose={vi.fn()} onChanged={vi.fn()} />)
 const button = await screen.findByRole('button', {name:'紹介を止める'}) as HTMLButtonElement
 await waitFor(()=>expect(button.disabled).toBe(false))
 fireEvent.click(button)
 await screen.findByText(/紹介を止められたか確認できません/)
 fireEvent.click(button)
 expect(calls.archive).toHaveBeenCalledTimes(1)
})

const person = (isActive: boolean) => ({ success: true, data: [{ id: 'p1', name: '紹介者', isActive }] })
const openUnknown = async (choice: 'pause' | 'archive' = 'pause') => {
 const props = { target: { id: 'p1', name: '紹介者' }, accountId: 'a', onClose: vi.fn(), onChanged: vi.fn() }
 calls.archive.mockRejectedValue(new TypeError('Failed to fetch'))
 const view = render(<AffiliateArchiveDialog {...props} />)
 await screen.findByRole('button', { name: '紹介を止める' })
 if (choice === 'archive') {
  fireEvent.click(await screen.findByRole('radio', { name: /このままアーカイブする/ }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '紹介者' } })
 }
 const button = () => screen.getByRole('button', { name: choice === 'archive' ? 'アーカイブする' : '紹介を止める' }) as HTMLButtonElement
 await waitFor(() => expect(button().disabled).toBe(false))
 fireEvent.click(button())
 return { ...props, view, button, reload: () => screen.findByRole('button', { name: '一覧を読み直す' }) }
}

it('返事が無い後は、一覧を読んでいる間も読めなかった後も押せず、まだ計測中と分かれば押し直せる', async () => {
 let fail!: (cause: Error) => void
 calls.list.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
 const opened = await openUnknown()
 await screen.findByRole('button', { name: /読み直しています/ })
 expect(opened.button().disabled).toBe(true)
 fail(new TypeError('Failed to fetch'))
 const reload = await opened.reload()
 expect(screen.getByRole('dialog').textContent).not.toContain('失敗')
 expect(screen.getByText('一覧を読み直して、今の状態が分かると押せます')).toBeTruthy()
 expect(opened.button().disabled).toBe(true)
 expect(opened.onClose).not.toHaveBeenCalled()
 calls.list.mockResolvedValueOnce(person(true))
 fireEvent.click(reload)
 await screen.findByText(/今は計測中です。もう一度押すと止めます/)
 expect(screen.queryByText('一覧を読み直して、今の状態が分かると押せます')).toBeNull()
 expect(opened.button().disabled).toBe(false)
 expect(calls.archive).toHaveBeenCalledTimes(1)
 fireEvent.click(opened.button())
 await waitFor(() => expect(calls.archive).toHaveBeenCalledTimes(2))
})

it('一覧で止まっていると分かれば窓を閉じて知らせ、もう一度送らない', async () => {
 calls.list.mockResolvedValue(person(false))
 const opened = await openUnknown()
 await waitFor(() => expect(opened.onClose).toHaveBeenCalledTimes(1))
 expect(calls.toast.mock.calls[0]![0]).toContain('紹介は止まっています')
 expect(calls.archive).toHaveBeenCalledTimes(1)
})

it.each([['archived', 1], ['paused', 0]])('アーカイブは止まっているだけでは済んだと言わない（%s）', async (lifecycle, closes) => {
 calls.list.mockResolvedValue(person(false))
 calls.archive.mockImplementation(async () => { calls.lifecycle = lifecycle as string; throw new TypeError('Failed to fetch') })
 const opened = await openUnknown('archive')
 calls.lifecycle = lifecycle as string
 if (closes) await waitFor(() => expect(opened.onClose).toHaveBeenCalledTimes(1))
 else {
  await screen.findByText(/まだアーカイブされていません/)
  expect(opened.onClose).not.toHaveBeenCalled()
 }
})

it('一覧にこの人がいない時は、分かったことにせず押せないままにする', async () => {
 calls.list.mockResolvedValue({ success: true, data: [] })
 const opened = await openUnknown()
 await screen.findByText(/一覧にこの人が見つかりませんでした/)
 expect(opened.button().disabled).toBe(true)
})

it('店が替わったら窓を閉じ、送っていた分の結果は元の店の話として知らせる', async () => {
 let fail!: (cause: Error) => void
 calls.list.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
 const opened = await openUnknown()
 await screen.findByRole('button', { name: /読み直しています/ })
 opened.view.rerender(<AffiliateArchiveDialog target={opened.target} accountId="b" onClose={opened.onClose} onChanged={opened.onChanged} />)
 expect(opened.onClose).toHaveBeenCalledTimes(1)
 fail(new TypeError('Failed to fetch'))
 await waitFor(() => expect(calls.toast.mock.calls[0]?.[0]).toContain('元のアカウントの一覧で確かめてください'))
})

it.each(['pause', 'archive'] as const)('結果が分からないまま閉じて開き直しても、一覧で分かるまで送れない（%s）', async (choice) => {
 const opened = await openUnknown(choice)
 await opened.reload()
 const show = (target: { id: string; name: string } | null, accountId = 'a') =>
  opened.view.rerender(<AffiliateArchiveDialog target={target} accountId={accountId} onClose={opened.onClose} onChanged={opened.onChanged} />)
 show(null)
 show({ id: 'p2', name: '別の人' })
 await waitFor(() => expect((screen.getByRole('button', { name: '紹介を止める' }) as HTMLButtonElement).disabled).toBe(false))
 show(null)
 show(null, 'b')
 let answer!: (value: unknown) => void
 calls.list.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
 show({ id: 'p1', name: '紹介者' })
 const stop = () => screen.getByRole('button', { name: '紹介を止める' }) as HTMLButtonElement
 await screen.findByRole('button', { name: /読み直しています/ })
 expect(stop().disabled).toBe(true)
 fireEvent.click(stop())
 expect(calls.archive).toHaveBeenCalledTimes(1)
 answer(person(true))
 await waitFor(() => expect(stop().disabled).toBe(false))
})


it('独立: 選択店Aから所属店Bの人へ送信中、Bに切り替えても再送しない', async () => {
 calls.get.mockResolvedValue({success:true,data:{lineAccountId:'other'}})
 let release!: (value: unknown)=>void
 calls.archive.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve}))
 calls.archive.mockResolvedValue({success:true})
 const props={target:{id:'p1',name:'紹介者'},onClose:vi.fn(),onChanged:vi.fn()}
 const view=render(<AffiliateArchiveDialog {...props} accountId="a" />)
 const first=await screen.findByRole('button',{name:'紹介を止める'})
 await waitFor(()=>expect(first).toHaveProperty('disabled',false))
 fireEvent.click(first)
 expect(calls.archive).toHaveBeenCalledTimes(1)
 view.rerender(<AffiliateArchiveDialog {...props} accountId="other" target={null}/>)
 view.rerender(<AffiliateArchiveDialog {...props} accountId="other" />)
 const second=await screen.findByRole('button',{name:'紹介を止める'})
 await screen.findByText('店B')
 await act(async()=>{await Promise.resolve()})
 fireEvent.click(second)
 expect(calls.archive).toHaveBeenCalledTimes(1)
 await act(async()=>{release({success:true})})
})

it('独立: 確認中の窓を開き直し、前の読み取りが失敗しても再確認を押せる', async () => {
 calls.archive.mockRejectedValue(new TypeError('Failed to fetch'))
 let reject!: (error: unknown)=>void
 calls.list.mockImplementationOnce(()=>new Promise((_resolve,r)=>{reject=r}))
 const props={target:{id:'p1',name:'紹介者'},onClose:vi.fn(),onChanged:vi.fn(),accountId:'a'}
 const view=render(<AffiliateArchiveDialog {...props}/>)
 const first=await screen.findByRole('button',{name:'紹介を止める'})
 await waitFor(()=>expect(first).toHaveProperty('disabled',false))
 fireEvent.click(first)
 await waitFor(()=>expect(calls.list).toHaveBeenCalledTimes(1))
 view.rerender(<AffiliateArchiveDialog {...props} target={null}/>)
 view.rerender(<AffiliateArchiveDialog {...props}/>)
 await act(async()=>{reject(new TypeError('Failed to fetch'));await Promise.resolve()})
 const retry=await screen.findByRole('button',{name:'一覧を読み直す'})
 expect(retry).toHaveProperty('disabled',false)
})

it('影響確認の応答の形が欠けた成功応答では、0件と見せずに確認失敗を案内して操作させない', async () => {
 calls.impact.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
 render(<AffiliateArchiveDialog target={{ id: 'p1', name: '紹介者' }} accountId="a" onClose={vi.fn()} onChanged={vi.fn()} />)
 expect(await screen.findByText('使われている場所を確認できませんでした')).toBeTruthy()
 const button = screen.getByRole('button', { name: '紹介を止める' }) as HTMLButtonElement
 expect(button.disabled).toBe(true)
 fireEvent.click(button)
 expect(calls.archive).not.toHaveBeenCalled()
})
