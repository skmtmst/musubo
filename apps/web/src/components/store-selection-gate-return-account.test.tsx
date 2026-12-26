// @vitest-environment happy-dom
/*
 * 店舗が選ばれていないときに、一覧から開いた詳細（戻り先 returnTo・returnAccount を持つURL）を開いた場合。
 * 元の一覧のアカウントが見られるアカウントなら名指しし、押すとそのアカウントを選んで同じ画面をそのまま開く。
 * 統括を開けない人でも、統括の一覧を通らずに正しい詳細へ進める。
 * 名指しできないとき（印が無い・空・見られないアカウント）は、今までどおり統括の一覧へ案内する。
 * なお、予約詳細（/booking/bookings/detail?id=...）は URL の印に頼らずサーバーで予約の所属店を確かめる専用案内を出し、
 * ここでの共通 returnAccount 案内は所属店確認の口を持たない店舗単位の編集・詳細画面（/templates/edit など）で検査する。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { storeSelectionHref } from '@/lib/hq-navigation'
import { returnAccountTarget } from '@/lib/store-route-guard'

const state = vi.hoisted(() => ({
  pathname: '/templates/edit',
  selectedAccountId: null as string | null,
  accounts: [] as Array<{ id: string; name: string; displayName?: string }>,
  setSelectedAccountId: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'prefetch' && key !== 'replace')) }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    loading: false,
    selectedAccountId: state.selectedAccountId,
    accounts: state.accounts,
    error: null,
    refreshing: false,
    refreshAccounts: vi.fn(),
    setSelectedAccountId: state.setSelectedAccountId,
  }),
}))
vi.mock('./line-account-entry-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))

import StoreSelectionGate from './store-selection-gate'

const ACCOUNTS = [
  { id: 'acc-1', name: 'shibuya', displayName: '見本 渋谷店' },
  { id: 'acc-2', name: 'honten', displayName: '見本 本店' },
]
const RETURN_TO = encodeURIComponent('/templates?page=2')
const detailUrl = (returnAccount?: string) =>
  `/templates/edit?id=tpl-1&returnTo=${RETURN_TO}${returnAccount === undefined ? '' : `&returnAccount=${encodeURIComponent(returnAccount)}`}`

function Child() {
  return React.createElement('div', null, 'テンプレートの詳細の本文')
}
const renderGate = () => render(React.createElement(StoreSelectionGate, null, React.createElement(Child)))

beforeEach(() => {
  state.pathname = '/templates/edit'
  state.selectedAccountId = null
  state.accounts = ACCOUNTS
  state.setSelectedAccountId.mockReset()
})
afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

describe('店舗未選択で、戻り先を持つ詳細を開いたとき', () => {
  it('元の一覧のアカウントを名指しし、押すとそのアカウントを選ぶ（同じ画面・戻り先はそのまま）', () => {
    window.history.replaceState({}, '', detailUrl('acc-2'))
    const { rerender } = renderGate()

    expect(screen.getByRole('heading', { name: 'LINE公式アカウントを選んでください' })).toBeTruthy()
    expect(screen.getByText(/「見本 本店」の画面です/)).toBeTruthy()
    expect(screen.queryByText('テンプレートの詳細の本文')).toBeNull()
    // 統括の一覧を通る案内は出さない（統括を開けない人の行き止まりにしない）。
    expect(screen.queryByRole('link', { name: 'LINE公式アカウントを選択する' })).toBeNull()

    // ボタンは名前＋「を選ぶ」。全角かっこで始めると文字が右へ寄って見えるので付けない（説明の文だけ「」で囲む）。
    fireEvent.click(screen.getByRole('button', { name: '見本 本店 を選ぶ' }))
    expect(state.setSelectedAccountId).toHaveBeenCalledTimes(1)
    expect(state.setSelectedAccountId).toHaveBeenCalledWith('acc-2')
    // 画面を移らない。戻り先と元の一覧のアカウントは URL に残る。
    expect(`${window.location.pathname}${window.location.search}`).toBe(detailUrl('acc-2'))

    // 選び終えると、同じ URL のまま詳細の本文を出す。
    state.selectedAccountId = 'acc-2'
    rerender(React.createElement(StoreSelectionGate, null, React.createElement(Child)))
    expect(screen.getByText('テンプレートの詳細の本文')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'LINE公式アカウントを選んでください' })).toBeNull()
  })

  it('表示名が無いアカウントは登録名で名指しする', () => {
    state.accounts = [{ id: 'acc-3', name: '見本 新店' }, ...ACCOUNTS]
    window.history.replaceState({}, '', detailUrl('acc-3'))
    renderGate()
    fireEvent.click(screen.getByRole('button', { name: '見本 新店 を選ぶ' }))
    expect(state.setSelectedAccountId).toHaveBeenCalledWith('acc-3')
  })

  it.each([
    ['見られないアカウント', 'acc-other'],
    ['空の印（店舗を選ばずに開いた一覧から来た）', ''],
    ['印なし', undefined],
  ])('%sのときは名指しせず、今までどおり統括の一覧へ案内する', (_name, returnAccount) => {
    const url = detailUrl(returnAccount)
    window.history.replaceState({}, '', url)
    renderGate()

    expect(screen.getByRole('heading', { name: 'LINE公式アカウントを選んでください' })).toBeTruthy()
    expect(screen.getByText('この画面はLINE公式アカウントごとのデータを扱います。統括のアカウント一覧から選んでください。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /を選ぶ$/ })).toBeNull()
    expect(screen.getByRole('link', { name: 'LINE公式アカウントを選択する' }).getAttribute('href')).toBe(storeSelectionHref(url))
    expect(state.setSelectedAccountId).not.toHaveBeenCalled()
  })
})

describe('元の一覧のアカウントの読み取り', () => {
  it('見られるアカウントに入っている印だけを返す', () => {
    expect(returnAccountTarget(detailUrl('acc-2'), ACCOUNTS)?.id).toBe('acc-2')
    expect(returnAccountTarget(detailUrl('acc-other'), ACCOUNTS)).toBeNull()
    expect(returnAccountTarget(detailUrl(''), ACCOUNTS)).toBeNull()
    expect(returnAccountTarget(detailUrl(), ACCOUNTS)).toBeNull()
    expect(returnAccountTarget('', ACCOUNTS)).toBeNull()
    expect(returnAccountTarget(detailUrl('acc-2'), [])).toBeNull()
  })
})
