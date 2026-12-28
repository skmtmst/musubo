// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LastLineEnd from './last-line-end'

const account = vi.hoisted(() => ({ select: vi.fn() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ setSelectedAccountId: account.select }) }))

let host: HTMLDivElement
let root: Root
const onSchedule = vi.fn(async (_endAt: string) => {})
const onEndNow = vi.fn(async () => {})
const onBack = vi.fn()

beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  onSchedule.mockClear(); onEndNow.mockClear(); onBack.mockClear()
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const base = {
  lineName: 'musubo店舗', now: '2027-01-01T00:00:00+09:00',
  onSchedule, onEndNow, onBack,
} as const

describe('最後のLINEの利用終了', () => {
  it('月払いは次の請求日前日までの利用を初期選択し、終了を予約する', async () => {
    await act(async () => root.render(<LastLineEnd {...base} schedule={{ billingState: 'active', interval: 'month', nextMonthlyChargeAt: '2027-01-08T10:00:00+09:00' }} />))
    expect(host.textContent).toContain('次の請求日の前日に終了する')
    expect(host.textContent).toContain('2027年1月7日')
    expect(host.textContent).toContain('2027年1月8日の請求は発生しません')
    await act(async () => { [...host.querySelectorAll('button')].find((button) => button.textContent === 'この内容で終了を予約する')!.click() })
    expect(onSchedule).toHaveBeenCalledWith('2027-01-07T15:00:00.000Z')
    expect(onEndNow).not.toHaveBeenCalled()
  })

  it('即時終了には別の最終確認を必須とする', async () => {
    await act(async () => root.render(<LastLineEnd {...base} schedule={{ billingState: 'active', interval: 'year', nextAnnualRenewalAt: '2027-12-08T10:00:00+09:00' }} />))
    await act(async () => { (host.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement).click() })
    await act(async () => { [...host.querySelectorAll('button')].find((button) => button.textContent === '終了内容を確認する')!.click() })
    expect(onEndNow).not.toHaveBeenCalled()
    expect(host.textContent).toContain('この操作は取り消せません')
    await act(async () => { [...host.querySelectorAll('button')].find((button) => button.textContent === '今すぐ利用を終了する')!.click() })
    expect(onEndNow).toHaveBeenCalledOnce()
  })

  it('無料体験中は初回請求前日までの利用を示す', async () => {
    await act(async () => root.render(<LastLineEnd {...base} schedule={{ billingState: 'trialing', interval: 'month', trialFirstChargeAt: '2027-01-08T10:00:00+09:00' }} />))
    expect(host.textContent).toContain('無料体験の最終日まで利用する')
    expect(host.textContent).toContain('無料体験後の初回請求日')
    expect(host.textContent).toContain('2027年1月7日')
    expect(host.textContent).toContain('2027年1月8日の請求は発生しません')
  })
})

it.each(['', undefined])('対象名が欠けても画面名と復帰口を保つ（%s）', async (lineName) => {
  await act(async () => root.render(<LastLineEnd {...base} lineName={lineName as string} schedule={{ billingState: 'active', interval: 'month', nextMonthlyChargeAt: '2027-01-08T10:00:00+09:00' }} />))
  expect(host.querySelector('h1')?.textContent).toContain('最後のLINEの利用を終了しますか')
  expect(host.textContent).toContain('LINEアカウント（名前を確認できません）')
  expect(host.querySelector('button')).not.toBeNull()
  expect(onEndNow).not.toHaveBeenCalled()
})

describe('データが残る最終日の案内', () => {
  const monthly = { billingState: 'active', interval: 'month', nextMonthlyChargeAt: '2027-01-08T00:00:00+09:00' } as const
  const links = () => [...host.querySelectorAll('a')].map((link) => link.textContent)

  it('選んだ終了日に合わせて、残る最終日を変える', async () => {
    await act(async () => root.render(<LastLineEnd {...base} saves={['booking']} schedule={monthly} />))
    expect(host.textContent).toContain('データは2027年4月7日まで残ります')
    expect(links()).toEqual(['友だちを保存する', '予約を保存する', 'フォームの回答を保存する', '請求書を開く'])
    await act(async () => { (host.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement).click() })
    expect(host.textContent).toContain('データは2027年3月31日まで残ります')
    await act(async () => root.render(<LastLineEnd {...base} lineAccountId="line-one" schedule={monthly} />))
    const friends = [...host.querySelectorAll('a')].find((link) => link.textContent === '友だちを保存する')!
    friends.addEventListener('click', (event) => event.preventDefault())
    await act(async () => friends.click())
    expect(account.select).toHaveBeenCalledWith('line-one')
  })

  it('飲食店の予約はまとめて保存できないと伝え、イベント予約は開催回ごとと伝える', async () => {
    await act(async () => root.render(<LastLineEnd {...base} saves={['restaurant']} schedule={monthly} />))
    expect(links()).not.toContain('予約を保存する')
    expect(host.textContent).toContain('予約・トーク・タグ・友だち情報は、まとめて保存できません')
    await act(async () => root.render(<LastLineEnd {...base} saves={['event']} endedLines schedule={monthly} />))
    expect(links()).toContain('イベント予約を保存する')
    expect(host.textContent).toContain('開催回ごとに保存します')
    expect(host.textContent).toContain('前に終了したLINEのデータも消えます')
  })

  it('終了した後は再開への道を出し、未払いがあれば先に払うことを伝える', async () => {
    await act(async () => root.render(<LastLineEnd {...base} phase="ended" endedAt="2027-01-07T15:00:00.000Z" unpaidInvoiceYen={5900} schedule={monthly} />))
    expect(host.textContent).toContain('データは2027年4月7日まで残ります')
    expect(host.textContent).toContain('未払いを支払って利用を再開すると')
    expect(host.querySelector('a[href="/hq/billing/resume"]')).not.toBeNull()
  })

  it('終了した時刻が分からない時は、日付を作らずに日数だけ伝える', async () => {
    await act(async () => root.render(<LastLineEnd {...base} phase="ended" schedule={monthly} />))
    expect(host.textContent).toContain('データは終了から90日残ります')
  })
})
