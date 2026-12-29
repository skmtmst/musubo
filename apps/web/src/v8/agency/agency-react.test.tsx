// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/agency', useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('') }))

import RewardMonths from './reward-months'
import ReferralList from './referral-list'
import type { RewardMonth } from './api'
import { AgencyAssignDialog, AgencyInfoDialog, AgencyPatternDialog, PaidDialog, PatternDialog } from '../ops/agency-dialogs'
import type { RewardPattern } from './api'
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

  const patterns: RewardPattern[] = [
    { id: 'p1', name: '基本', standard: true, percent: 20, base: 'basic', months: 12, tiers: [], agencies: 1, updatedAt: '2026-12-01', updatedBy: '運営' },
    { id: 'p2', name: '紹介の数で上がる', standard: false, percent: 20, base: 'basic', months: null, tiers: [{ from: 5, percent: 25 }], agencies: 0, updatedAt: '2026-12-01', updatedBy: '運営' },
  ]
  const stubPatterns = (rows: RewardPattern[]) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: rows }), { headers: { 'content-type': 'application/json' } })))
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const pick = async (name: RegExp) => {
    fireEvent.click(screen.getByRole('button', { name: /代理店報酬/ }))
    fireEvent.click(await screen.findByRole('radio', { name }))
    press('選択する')
  }

  it('代理店を追加する時は、標準が選ばれていて、プルダウンで替えられる。選んだ中身が下に出る', async () => {
    stubPatterns(patterns)
    const onSave = vi.fn(async () => {})
    render(<AgencyInfoDialog onSave={onSave} onClose={vi.fn()} />)
    expect(await screen.findByText('20%・基本料金だけ・はじめの 12 か月')).toBeTruthy()
    type('代理店の名前', '見本パートナーズ'); type('担当者の名前', '山田'); type('メールアドレス', 'a@example.com')
    await pick(/紹介の数で上がる/)
    expect(screen.getByText(/紹介が 5社から 25%/)).toBeTruthy()
    press('追加してリンクを作る')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ name: '見本パートナーズ', contactName: '山田', email: 'a@example.com', patternId: 'p2' }))
  })

  it('代理店報酬がまだ無い時も、代理店は追加できる', async () => {
    stubPatterns([])
    const onSave = vi.fn(async () => {})
    render(<AgencyInfoDialog onSave={onSave} onClose={vi.fn()} />)
    expect(await screen.findByText(/代理店報酬がまだありません/)).toBeTruthy()
    type('代理店の名前', 'A'); type('担当者の名前', 'B'); type('メールアドレス', 'a@example.com')
    press('追加してリンクを作る')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ patternId: null })))
  })

  it('替える時は理由が要り、続く期間が短くなる時は、報酬が止まる事を知らせる', async () => {
    stubPatterns(patterns)
    const onSave = vi.fn(async () => {})
    render(<AgencyPatternDialog agencyName="見本パートナーズ" current={{ id: 'p2', rate: patterns[1]! }} onSave={onSave} onClose={vi.fn()} />)
    await screen.findByText(/紹介が 5社から 25%/)
    await pick(/基本/)
    expect(screen.getByText(/12 か月を過ぎた紹介先の報酬は、次の月から止まります/)).toBeTruthy()
    type('替える理由', '見直し')
    press('替える')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ patternId: 'p1', reason: '見直し' }))
  })

  it('作る時は、段の社数も割合も上の段より大きくないと進めない', async () => {
    const onSave = vi.fn(async () => {})
    render(<PatternDialog onSave={onSave} onClose={vi.fn()} />)
    type('代理店報酬の名前', '紹介の数'); type('報酬の割合', '20')
    press('段を足す'); type('1つ目の段の割合', '20')
    expect(screen.getByText('割合は、上の段より大きくしてください')).toBeTruthy()
    type('1つ目の段の割合', '25')
    press('作る')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ name: '紹介の数', percent: 20, base: 'basic', months: null, tiers: [{ from: 5, percent: 25 }], standard: false, reason: '' }))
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
