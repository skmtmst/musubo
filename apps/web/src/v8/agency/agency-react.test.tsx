// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/agency', useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('') }))

import RewardMonths from './reward-months'
import ReferralList from './referral-list'
import type { RewardMonth } from './api'
import { AgencyAssignDialog, PaidDialog, RewardDialog } from '../ops/agency-dialogs'
import { readAgency } from '@/app/register/agency-link'

const month = (input: Partial<RewardMonth>): RewardMonth => ({ month: '2026-10', status: 'fixed', companies: 1, paidAmount: 32000, reward: 6400, payOn: '2026-12-31', lines: [{ companyName: '見本カフェ', paidAmount: 32000, reward: 6400 }], ...input })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T12:00:00+09:00') }); localStorage.clear() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

describe('月ごとの報酬', () => {
  it('代理店の画面には、支払いの操作も遅れの表示も出さない', () => {
    render(<RewardMonths months={[month({ payOn: '2026-11-30' })]} />)
    expect(screen.queryByRole('button', { name: '支払い済みにする' })).toBeNull()
    expect(screen.queryByText('（過ぎています）')).toBeNull()
    press('内訳')
    expect(screen.getByText('入金 ¥32,000')).toBeTruthy()
  })

  it('運営には、確定した月だけに支払いの操作を出し、0円の月には出さない', () => {
    const onPaid = vi.fn(); const onUnpaid = vi.fn()
    render(<RewardMonths months={[month({ month: '2026-12', status: 'counting' }), month({ month: '2026-11', reward: 0, payOn: '2027-01-31' }), month({ payOn: '2026-11-30' }), month({ month: '2026-09', status: 'paid' })]} onPaid={onPaid} onUnpaid={onUnpaid} />)
    expect(screen.getAllByRole('button', { name: '支払い済みにする' })).toHaveLength(1)
    expect(screen.getByText('お支払いはありません')).toBeTruthy()
    expect(screen.getAllByText('（過ぎています）')).toHaveLength(1)
    press('支払い済みを取り消す')
    expect(onUnpaid).toHaveBeenCalledWith(expect.objectContaining({ month: '2026-09' }))
  })
})

it('紹介した契約先は、会社名と状態だけを出す', () => {
  render(<ReferralList rows={[{ id: '1', companyName: '見本美容室', appliedAt: '2026-12-20T00:00:00+09:00', status: 'applied', rewardUntil: null }]} />)
  expect(screen.getByText('見本美容室')).toBeTruthy()
  expect(screen.getByText('申し込み')).toBeTruthy()
})

describe('運営の窓', () => {
  it('保存できなかった時は、窓を閉じずに理由を出す', async () => {
    const onClose = vi.fn()
    const onSave = vi.fn(async () => { throw new TypeError('offline') })
    render(<PaidDialog agencyName="見本パートナーズ" month={month({})} onSave={onSave} onClose={onClose} />)
    press('支払い済みにする')
    await waitFor(() => expect(screen.getByText(/通信できませんでした/)).toBeTruthy())
    expect(onSave).toHaveBeenCalledWith('2026-12-27')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('報酬は、割合・対象・期間・理由をそのまま送る。標準に戻す時は標準とだけ送る', async () => {
    const rate = { percent: 20, base: 'basic' as const, months: 12 }
    const onSave = vi.fn(async () => {})
    render(<RewardDialog agencyName="見本パートナーズ" current={rate} standard={rate} custom onSave={onSave} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('報酬の割合'), { target: { value: '30.5' } })
    fireEvent.change(screen.getByLabelText('変える理由'), { target: { value: '特別' } })
    press('変更する')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ percent: 30.5, base: 'basic', months: 12, reason: '特別' }))
    cleanup()
    render(<RewardDialog agencyName="見本パートナーズ" current={rate} standard={rate} onSave={onSave} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('変える理由'), { target: { value: '戻す' } })
    press('変更する')
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ useStandard: true, reason: '戻す' }))
  })

  it('代理店を付ける時は、お店に話した印が無いと進めない', () => {
    render(<AgencyAssignDialog tenantName="見本カフェ" current="" agencies={[{ id: 'a1', name: '見本パートナーズ' }]} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText('別の代理店を選んでください')).toBeTruthy()
  })
})

describe('登録リンク', () => {
  const answer = (ok: boolean) => vi.fn(async () => ({ ok, json: async () => (ok ? { success: true, data: { name: '見本パートナーズ' } } : { success: false }) }))

  it('数字10けたの時だけ確かめ、開き直しても30日は同じ代理店につなぐ', async () => {
    const fetchMock = answer(true); vi.stubGlobal('fetch', fetchMock)
    window.history.replaceState(null, '', '/register?a=12345')
    expect(await readAgency()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    window.history.replaceState(null, '', '/register?a=4820917365')
    expect(await readAgency()).toEqual({ code: '4820917365', name: '見本パートナーズ' })
    window.history.replaceState(null, '', '/register')
    expect(await readAgency()).toEqual({ code: '4820917365', name: '見本パートナーズ' })
    vi.setSystemTime(new Date('2027-01-27T12:00:00+09:00'))
    expect(await readAgency()).toBeNull()
  })

  it('使えないリンクなら、ふつうの申し込みにする', async () => {
    vi.stubGlobal('fetch', answer(false))
    window.history.replaceState(null, '', '/register?a=4820917365')
    expect(await readAgency()).toBeNull()
  })
})
