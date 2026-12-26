// @vitest-environment happy-dom
/*
 * 一斉配信の再送の窓：開いた時に範囲を1回読み、読み終えるまで確定させず、変わっていたら読み直して押し直してもらう。
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { BroadcastRetryScopeSnapshot } from '@line-crm/shared'
import { ApiError } from '@/lib/api/transport/errors'

const fixture = vi.hoisted(() => ({ retryFailed: vi.fn(), retryScope: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: { broadcasts: { retryFailed: fixture.retryFailed, retryScope: fixture.retryScope } } }))

import BroadcastRetryDialog, { RETRY_CHANGED_NOTICE, RETRY_OUT_OF_SCOPE_NOTICE } from './broadcast-retry-dialog'

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function snapshot(over: { version?: number; withoutStopped?: number; all?: number; stopped?: number; rateLimited?: number; inactive?: number } = {}): BroadcastRetryScopeSnapshot {
  const withoutStopped = over.withoutStopped ?? 3
  const all = over.all ?? withoutStopped
  return {
    version: over.version ?? 4,
    retryableCount: all,
    inactiveAccountCount: over.inactive ?? 0,
    outOfScopeUnsentCount: 0,
    retryBreakdown: { rateLimited: over.rateLimited ?? withoutStopped, stopped: over.stopped ?? all - withoutStopped, interpolation: 0, coupon: 0, unsent: 0 },
    retryScopes: {
      all: { before: '2026-01-01T00:00:00.000Z', includeStopped: true, expectedCount: all, token: 'tok-all' },
      withoutStopped: { before: '2026-01-01T00:00:00.000Z', includeStopped: false, expectedCount: withoutStopped, token: 'tok-without' },
    },
  }
}
const ok = (value: BroadcastRetryScopeSnapshot) => ({ success: true, data: value })

function renderDialog(onDone = vi.fn()) {
  render(<BroadcastRetryDialog open broadcastId="b1" onDone={onDone} onCancel={() => undefined} />)
  return onDone
}
const confirmButton = () => screen.getByRole('button', { name: '再送する', exact: true }) as HTMLButtonElement
const press = async () => { await act(async () => { fireEvent.click(confirmButton()) }) }

describe('再送の窓の範囲', () => {
  it('開いた時に範囲を1回だけ読み、読み終えるまでは送らない', async () => {
    let resolve: (value: unknown) => void = () => undefined
    fixture.retryScope.mockImplementation(() => new Promise((r) => { resolve = r }))
    renderDialog()
    expect(fixture.retryScope).toHaveBeenCalledTimes(1)
    expect(fixture.retryScope).toHaveBeenCalledWith('b1')
    expect(screen.getAllByText('送り直せる人数を確かめています。')).toHaveLength(1)
    expect(screen.getByText('確かめ終えるまでお待ちください。')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain('送り直します')
    await press()
    expect(fixture.retryFailed).not.toHaveBeenCalled()
    await act(async () => { resolve(ok(snapshot())) })
    await screen.findByText(/送り直せる 3人へ/)
    expect(fixture.retryScope).toHaveBeenCalledTimes(1)
  })

  it.each([[0, 0], [2, 1]])('公開されていないクーポンの人が %d 人の時、内訳の行は %d 行', async (coupon, lines) => {
    const value = snapshot()
    fixture.retryScope.mockResolvedValue(ok({ ...value, retryBreakdown: { ...value.retryBreakdown, coupon } }))
    renderDialog()
    await screen.findByText('混み合いで届かなかった 3人')
    expect(screen.queryAllByText(/クーポンが公開されておらず/).map((line) => line.textContent)).toEqual(lines ? ['クーポンが公開されておらず送らなかった 2人'] : [])
  })

  it('止めた人にも送るを選ぶと「要確認」の注意が出て「失敗」とは出ず、外すと消える', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot({ withoutStopped: 3, all: 5 })))
    renderDialog()
    await screen.findByText(/送り直せる 3人へ/)
    const dialogText = () => screen.getByRole('dialog').textContent ?? ''
    expect(dialogText()).not.toContain('止めた配信の続きも送ります')
    fireEvent.click(screen.getByRole('checkbox'))
    expect(dialogText()).toContain('止めた配信の続きも送ります。文面を確かめてください。')
    expect(dialogText()).toContain('要確認：')
    expect(dialogText()).not.toContain('失敗：')
    fireEvent.click(screen.getByRole('checkbox'))
    expect(dialogText()).not.toContain('止めた配信の続きも送ります')
    expect(dialogText()).not.toContain('要確認：')
  })

  it('範囲を読めなかった時は「送り直します」と言い切らず、状態と操作案内を重複なく出す', async () => {
    fixture.retryScope.mockRejectedValue(new Error('network'))
    renderDialog()
    expect(await screen.findAllByText('送り直せる人数を確かめられませんでした。')).toHaveLength(1)
    expect(screen.getByText('閉じて、もう一度開いてください。')).toBeTruthy()
    const text = screen.getByRole('dialog').textContent ?? ''
    expect(text).not.toContain('送り直します')
    expect(text.match(/確かめられませんでした/g)).toHaveLength(1)
    await press()
    expect(fixture.retryFailed).not.toHaveBeenCalled()
  })

  it.each([
    ['一覧の既定形', { items: [], total: 0 }],
    ['withoutStopped 欠落', { ...snapshot(), retryScopes: { all: snapshot().retryScopes.all } }],
    ['人数が数値でない', { ...snapshot(), retryScopes: { ...snapshot().retryScopes, withoutStopped: { ...snapshot().retryScopes.withoutStopped, expectedCount: Number.NaN } } }],
    ['合言葉が空', { ...snapshot(), retryScopes: { ...snapshot().retryScopes, withoutStopped: { ...snapshot().retryScopes.withoutStopped, token: '' } } }],
  ])('応答の形が欠けた成功応答（%s）でも落ちずに理由を出し、送らない', async (_label, broken) => {
    fixture.retryScope.mockResolvedValue({ success: true, data: broken as never })
    renderDialog()
    expect(await screen.findAllByText('送り直せる人数を確かめられませんでした。')).toHaveLength(1)
    expect(screen.getByText('閉じて、もう一度開いてください。')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain('送り直します')
    await press()
    expect(fixture.retryFailed).not.toHaveBeenCalled()
  })

  it('既定は止めた人を除いた範囲で送り、版と範囲をそのまま添える', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot({ withoutStopped: 3, all: 5 })))
    fixture.retryFailed.mockResolvedValue({ success: true, retryTargets: 3 })
    const onDone = renderDialog()
    await screen.findByText(/送り直せる 3人へ/)
    await press()
    expect(fixture.retryFailed).toHaveBeenCalledWith('b1', 4, expect.objectContaining({ includeStopped: false, expectedCount: 3, token: 'tok-without' }))
    expect(onDone).toHaveBeenCalledWith('3人に送り直しを始めました。')
  })

  it('止めた人も選ぶと人数と範囲が変わり、注意を出す', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot({ withoutStopped: 3, all: 5 })))
    fixture.retryFailed.mockResolvedValue({ success: true, retryTargets: 5 })
    renderDialog()
    await screen.findByText(/送り直せる 3人へ/)
    expect(screen.getByLabelText('送り直す人の内訳').textContent).toContain('止めたので送らなかった 2人')
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: /止めたので送らなかった 2人にも送る/ })) })
    expect(screen.getByText(/送り直せる 5人へ/)).toBeTruthy()
    expect(screen.getByText('止めた配信の続きも送ります。文面を確かめてください。')).toBeTruthy()
    await press()
    expect(fixture.retryFailed).toHaveBeenCalledWith('b1', 4, expect.objectContaining({ includeStopped: true, expectedCount: 5, token: 'tok-all' }))
  })

  it('停止中の店の人数を窓と成功の知らせに出す', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot({ withoutStopped: 3, inactive: 2 })))
    fixture.retryFailed.mockResolvedValue({ success: true, retryTargets: 3, skippedInactiveCount: 2 })
    const onDone = renderDialog()
    await screen.findByText('停止中の店の2人には送りません。')
    await press()
    expect(onDone).toHaveBeenCalledWith('3人に送り直しを始めました。停止中の店の2人には送っていません。')
  })

  it('送り直せる人が0人なら「送り直します」と言わず、0人の説明と閉じる案内を重複なく出す', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot({ withoutStopped: 0, all: 0, rateLimited: 0 })))
    renderDialog()
    expect(await screen.findAllByText('送り直せる人はいません。')).toHaveLength(1)
    expect(screen.getByText('閉じて宛先の状態を確認してください。')).toBeTruthy()
    const text = screen.getByRole('dialog').textContent ?? ''
    expect(text).not.toContain('送り直します')
    expect(text.match(/送り直せる人はいません/g)).toHaveLength(1)
    await press()
    expect(fixture.retryFailed).not.toHaveBeenCalled()
  })

  it('止めた人だけが残っている時は0人の内訳と選択案内を出し、選ぶと送れる説明に変わる', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot({ withoutStopped: 0, all: 2, stopped: 2, rateLimited: 0 })))
    renderDialog()
    expect(await screen.findByText('止めた人を除くと、送り直せる人はいません。')).toBeTruthy()
    expect(screen.getByText('止めた人にも送る場合は、上の項目を選んでください。')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain('送り直します')
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: /止めたので送らなかった 2人にも送る/ })) })
    expect(screen.getByText(/送り直せる 2人へLINEを送ります/)).toBeTruthy()
    expect(confirmButton().disabled).toBe(false)
  })
})

describe('押した時に範囲が変わっていた時', () => {
  it.each(['BULK_SCOPE_CHANGED', 'VERSION_MISMATCH', 'INVALID_BULK_SCOPE'])('%s は読み直して新しい数を見せ、自動では押し直さない', async (code) => {
    fixture.retryScope
      .mockResolvedValueOnce(ok(snapshot({ version: 4, withoutStopped: 3 })))
      .mockResolvedValueOnce(ok(snapshot({ version: 5, withoutStopped: 7 })))
    fixture.retryFailed
      .mockRejectedValueOnce(new ApiError(409, 'changed', code, { currentCount: 7 }))
      .mockResolvedValueOnce({ success: true, retryTargets: 7 })
    const onDone = renderDialog()
    await screen.findByText(/送り直せる 3人へ/)
    await press()
    await screen.findByText(/送り直せる 7人へ/)
    expect(screen.getByText(RETRY_CHANGED_NOTICE)).toBeTruthy()
    expect(fixture.retryScope).toHaveBeenCalledTimes(2)
    expect(fixture.retryFailed).toHaveBeenCalledTimes(1)
    expect(onDone).not.toHaveBeenCalled()
    await press()
    expect(fixture.retryFailed).toHaveBeenLastCalledWith('b1', 5, expect.objectContaining({ expectedCount: 7 }))
    expect(onDone).toHaveBeenCalledWith('7人に送り直しを始めました。')
  })

  it('送った記録の食い違いは送らずに理由を出す', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot()))
    fixture.retryFailed.mockRejectedValue(new ApiError(409, 'claim', 'OUT_OF_SCOPE_UNSENT_CLAIM', { currentCount: 3, outOfScopeUnsentCount: 1 }))
    const onDone = renderDialog()
    await screen.findByText(/送り直せる 3人へ/)
    await press()
    await screen.findByText(RETRY_OUT_OF_SCOPE_NOTICE)
    expect(fixture.retryScope).toHaveBeenCalledTimes(1)
    expect(onDone).not.toHaveBeenCalled()
  })

  it('送り直せる人がいなくなった時はその理由を出す', async () => {
    fixture.retryScope.mockResolvedValue(ok(snapshot()))
    fixture.retryFailed.mockRejectedValue(new ApiError(409, 'none', 'NO_RETRY_TARGET'))
    renderDialog()
    await screen.findByText(/送り直せる 3人へ/)
    await press()
    await screen.findByText('送り直せる人がいなくなりました。閉じて読み直してください。')
  })
})

it('別の配信の遅い範囲の返事は、今の窓へ入れない', async () => {
  let old!: (result:unknown)=>void
  fixture.retryScope.mockImplementationOnce(()=>new Promise(resolve=>{old=resolve})).mockResolvedValueOnce(ok(snapshot({version:5,withoutStopped:7})))
  const view=render(<BroadcastRetryDialog open broadcastId="b1" onDone={()=>{}} onCancel={()=>{}} />)
  view.rerender(<BroadcastRetryDialog open broadcastId="b2" onDone={()=>{}} onCancel={()=>{}} />)
  await screen.findByText(/送り直せる 7人へ/)
  await act(async()=>{old(ok(snapshot({version:4,withoutStopped:3})))})
  expect(screen.getByText(/送り直せる 7人へ/)).toBeTruthy()
  expect(fixture.retryFailed).not.toHaveBeenCalled()
})
