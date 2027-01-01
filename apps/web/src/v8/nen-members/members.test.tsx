// @vitest-environment happy-dom
import { chooseFavoriteFilter } from '@/test-utils/favorite-filters'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
/*
 * V8 会員（src/v8/nen-members）の動きの試験。BEHAVIOR.md を守る。
 * V8 のテーマで表示し、ランクを消す窓（移す先を先に選ぶ・版つきの DELETE）・
 * 409 で競合の帯・ライフタイムの「…」から直して保存・閲覧のみでは変更操作の理由を示す、を確かめる。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NenRankSettingsData } from '@/lib/nen-ranks-api'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const notifySaved = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ status: 'ready', stale: false, data: { style: 'ec', styleSelected: true } }) }))
vi.mock('@/components/shared/toast', () => ({ notifySaved, default: () => null }))

const fetchApi = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const push = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, fetchApi }
})
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/nen/members',
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => role.value }
})

import { ApiError } from '@/lib/api'
import MembersV8, { type MemberTab } from './members'

// 今年の日付は年を省いて出す。期待値と同じ2026年に時計を置く。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T03:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SETTINGS: NenRankSettingsData = {
  ranks: [
    { id: 'r-pt', key: 'platinum', name: 'プラチナ', annualThresholdYen: 200000, mileRatePercent: 3, tagId: 't-pt', tagName: '会員ランク：プラチナ', memberCount: 1 },
    { id: 'r-gd', key: 'gold', name: 'ゴールド', annualThresholdYen: 50000, mileRatePercent: 2, tagId: 't-gd', tagName: '会員ランク：ゴールド', memberCount: 3 },
    { id: 'r-sv', key: 'silver', name: 'シルバー', annualThresholdYen: 20000, mileRatePercent: 1.5, tagId: 't-sv', tagName: '会員ランク：シルバー', memberCount: 2 },
    { id: 'r-bz', key: 'bronze', name: 'ブロンズ', annualThresholdYen: 0, mileRatePercent: 1, tagId: 't-bz', tagName: '会員ランク：ブロンズ', memberCount: 6 },
  ],
  rules: {
    yearStartMonth: 1, applyOnReach: 'immediate', keepUntil: 'next_year_end', countOrders: 'paid',
    version: 3, syncStatus: 'synced', syncError: null, syncedAt: '2026-09-30T10:12:00+09:00', updatedAt: '2026-09-30T10:12:00+09:00',
  },
  milestones: [
    { id: 'm1', thresholdYen: 50000, title: 'なかよし', benefitKind: null, benefitNote: '送料無料クーポン 1 枚', notifyOnReach: true, reachedCount: 5 },
    { id: 'm2', thresholdYen: 300000, title: 'ずっといっしょ', benefitKind: null, benefitNote: null, notifyOnReach: true, reachedCount: 1 },
  ],
  kpis: { members: 12, annualTotalYen: 0, lifetimeTotalYen: 772800, balanceTotal: 0, usedThisMonth: 0, byRank: { platinum: 1, gold: 3, silver: 2, bronze: 6 }, linkedMembers: 9, petMembers: 8, monthPurchaseYen: 186400, monthBuyers: 7 },
}

let host: HTMLDivElement
let root: Root

async function settle(ms = 30) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })
}

async function render(tab: MemberTab, onRetry = () => {}) {
  await act(async () => {
    root.render(
      <MembersV8 accountId="acc-1" tab={tab} status="ready" settings={SETTINGS} onRetry={onRetry} onSaved={() => {}} onChangeTab={() => {}} />,
    )
  })
  await settle()
}

const buttons = () => Array.from(document.querySelectorAll('button'))
const byText = (text: string) => buttons().find((b) => b.textContent?.trim() === text)
const byLabel = (label: string) => buttons().find((b) => b.getAttribute('aria-label') === label)

async function click(target: Element | undefined) {
  expect(target).toBeTruthy()
  await act(async () => { fireEvent.click(target!) })
  await settle()
}

describe('V8 会員（src/v8/nen-members）', () => {
  it('利用不可なら会員データや一覧取得を表示しない', async () => {
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="members" status="forbidden" settings={SETTINGS} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />) })
    await settle()
    expect(host.textContent).toContain('この機能は使えません')
    expect(host.textContent).not.toContain('プラチナ')
    expect(byText('CSVで書き出す')).toBeUndefined()
    expect(fetchApi.mock.calls.some(([path]) => typeof path === 'string' && path.startsWith('/api/nen/members?'))).toBe(false)
  })

  it('失われたランクタグの復旧方法を案内する', async () => {
    const ranks = SETTINGS.ranks.map((rank, i) => i === 0 ? { ...rank, tagName: null } : rank)
    const onSaved = vi.fn()
    fetchApi.mockResolvedValue({ success: true, data: SETTINGS })
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={{ ...SETTINGS, ranks }} onRetry={() => {}} onSaved={onSaved} onChangeTab={() => {}} />) })
    await settle()
    expect(host.textContent).toContain('ランクのタグが見つかりません')
    expect(host.textContent).toContain('ランク設定を保存')
    expect(byText('保存して EC へ同期')?.disabled).toBe(false)
    await click(byText('保存して EC へ同期'))
    await click(byText('保存する'))
    expect(fetchApi.mock.calls.some(([path, options]) => path === '/api/nen/rank-settings' && options?.method === 'PUT')).toBe(true)
    expect(onSaved).toHaveBeenCalled()
  })

  it('未設定なら初期ランクを作る操作を出し、押すと設定を受け取る', async () => {
    const onSaved = vi.fn()
    fetchApi.mockResolvedValue({ success: true, data: SETTINGS })
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={{ ...SETTINGS, ranks: [], rules: null }} onRetry={() => {}} onSaved={onSaved} onChangeTab={() => {}} />) })
    await settle()
    await click(byText('初期ランクを作る'))
    expect(fetchApi.mock.calls.some(([path, options]) => path === '/api/nen/rank-settings/initialize' && options?.method === 'POST')).toBe(true)
    expect(onSaved).toHaveBeenCalledWith('acc-1', SETTINGS)
  })

  it('作成失敗を知らせて再試行できる', async () => {
    let attempts = 0
    fetchApi.mockImplementation(async (path: string) => {
      if (path === '/api/nen/rank-settings/initialize' && ++attempts === 1) throw new Error('failed')
      return { success: true, data: SETTINGS }
    })
    const onSaved = vi.fn()
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={{ ...SETTINGS, ranks: [], rules: null }} onRetry={() => {}} onSaved={onSaved} onChangeTab={() => {}} />) })
    await settle()
    await click(byText('初期ランクを作る'))
    expect(onSaved).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
    await click(byText('初期ランクを作る'))
    expect(onSaved).toHaveBeenCalledWith('acc-1', SETTINGS)
  })

  it('機能オフなどで閲覧できない時は初期化を出さない', async () => {
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="ranks" status="forbidden" settings={null} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />) })
    await settle()
    expect(byText('初期ランクを作る')).toBeUndefined()
    expect(host.textContent).toContain('権限')
  })

  it('閲覧のみでは初期化を押せず理由が示される', async () => {
    role.value = verifiedStaffRole('viewer')
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={{ ...SETTINGS, ranks: [], rules: null }} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />) })
    await settle()
    const button = byText('初期ランクを作る')!
    expect(button).toBeTruthy()
    expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(true)
    const reason = button.getAttribute('aria-describedby')
    expect(reason && document.getElementById(reason)?.textContent).toContain('オーナーか管理者')
  })

  it('ペット未登録でも絞り込めて、札を外すと全員へ戻る', async () => {
    await render('members')
    expect(byLabel('ペットの有無で絞り込む')).toBeUndefined()
    await chooseFavoriteFilter(/^登録あり/); await settle()
    expect(fetchApi.mock.calls.some(([path]) => String(path).includes('pet=with'))).toBe(true)
    await chooseFavoriteFilter('未登録'); await settle()
    expect(fetchApi.mock.calls.some(([path]) => String(path).includes('pet=without'))).toBe(true)
    await chooseFavoriteFilter('未登録'); await settle()
    expect(String(fetchApi.mock.calls.at(-1)?.[0])).not.toContain('pet=')
    expect(byLabel('ペットの有無で絞り込む')).toBeUndefined()
  })
  beforeEach(() => {
    document.documentElement.dataset.theme = 'v8'
    role.value = verifiedStaffRole('owner')
    fetchApi.mockReset()
    notifySaved.mockReset()
    push.mockReset()
    fetchApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/nen/rank-settings/r-sv/delete-preview')) return {success:true,data:{count:2,version:3,members:[{friendId:'a',customerId:'1'},{friendId:'b',customerId:null}]}}
      if (path.startsWith('/api/nen/rank-settings?')) return { success: true, data: SETTINGS }
      if (path.startsWith('/api/nen/members?')) return { success: true, data: { items: [], total: 0, page: 1, pageSize: 10, kpis: SETTINGS.kpis, ranks: [] } }
      return { success: true, data: {} }
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => { root.unmount() })
    host.remove()
    delete document.documentElement.dataset.theme
  })

  it('ランク設定は絵の形の値（¥200,000〜・3%）と固定の ¥0〜 を見せ、数の帯を出す', async () => {
    await render('ranks')
    const inputs = Array.from(host.querySelectorAll('input')).map((input) => input.value)
    expect(inputs).toContain('¥200,000〜')
    expect(inputs).toContain('3%')
    expect(host.textContent).toContain('¥0〜（固定）')
    expect(host.textContent).toContain('ゴールド以上')
    expect(host.textContent).toContain('今年の購入 ¥50,000 以上')
    expect(host.textContent).toContain('最後に送った日時 09/30 10:12')
  })

  it('「…」→ランクを削除する：移す先はひとつ下を先に選び、版つきで消す', async () => {
    const onRetry = vi.fn()
    await render('ranks', onRetry)
    await click(byLabel('ランク「シルバー」のその他操作'))
    await click(byText('ランクを削除する'))
    expect(document.body.textContent).toContain('「シルバー」を削除しますか？')
    expect(document.body.textContent).toContain('このランクには会員が 2 人います。')
    const dialog = document.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent).toContain('LINEアカウント')
    expect(dialog?.textContent).toContain('環境')
    fetchApi.mockImplementationOnce(async () => ({ success: true, data: { id: 'r-sv', replacementRankId: 'r-bz', movedMembers: 2, version: 4, operationId: 'op', ecSync: 'synced' } }))
    await click(byText('削除する'))
    const call = fetchApi.mock.calls.find(([path, options]) => String(path).startsWith('/api/nen/rank-settings/r-sv') && options?.method === 'DELETE')
    expect(call).toBeTruthy()
    expect(JSON.parse(call![1].body)).toEqual({ accountId: 'acc-1', replacementRankId: 'r-bz', expectedVersion: 3,confirmedMembers:[{friendId:'a',customerId:'1'},{friendId:'b',customerId:null}] })
    expect(onRetry).toHaveBeenCalled()
  })

  it('ランク削除の窓を閉じた後は古い確定を受け付けない', async () => {
    await render('ranks')
    await click(byLabel('ランク「シルバー」のその他操作'))
    await click(byText('ランクを削除する'))
    const button = byText('削除する')!
    const key = Object.keys(button).find(k => k.startsWith('__reactProps$'))!
    const oldClick = (button as unknown as Record<string, { onClick: (event: unknown) => void }>)[key].onClick
    await click([...document.querySelector('[role="alertdialog"]')!.querySelectorAll('button')].find(el => el.textContent?.trim() === 'キャンセル'))
    await act(async () => { oldClick({ preventDefault() {}, stopPropagation() {} }) })
    expect(fetchApi.mock.calls.some(([path, options]) => String(path).startsWith('/api/nen/rank-settings/r-sv') && options?.method === 'DELETE')).toBe(false)
  })

  it('確認中にランク設定の版が変わると窓を閉じる', async () => {
    await render('ranks')
    await click(byLabel('ランク「シルバー」のその他操作'))
    await click(byText('ランクを削除する'))
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={{ ...SETTINGS, rules: { ...SETTINGS.rules!, version: 4 } }} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />) })
    await settle()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(fetchApi.mock.calls.some(([path, options]) => String(path).startsWith('/api/nen/rank-settings/r-sv') && options?.method === 'DELETE')).toBe(false)
  })

  it('消すときに版が違う（409）と、タブの下に競合の帯が出る', async () => {
    await render('ranks')
    await click(byLabel('ランク「シルバー」のその他操作'))
    await click(byText('ランクを削除する'))
    fetchApi.mockImplementation(async (path: string, options?: { method?: string }) => {
      if (options?.method === 'DELETE') throw new ApiError(409, 'VERSION_CONFLICT')
      if (path.startsWith('/api/nen/rank-settings?')) return { success: true, data: { ...SETTINGS, rules: { ...SETTINGS.rules!, version: 4, updatedAt: '2026-10-01T14:02:00+09:00' } } }
      return { success: true, data: {} }
    })
    await click(byText('削除する'))
    expect(host.textContent).toContain('ほかの人が 14:02 にランク設定を保存しました')
    expect(byText('違いを比べる')).toBeTruthy()
    expect(byText('最新を読み込んで続ける')).toBeTruthy()
  })

  it('ランクの一覧人数と異なる場合も実際に移す全員の人数を確認する', async () => {
    fetchApi.mockImplementation(async (path:string)=>{
      if(path.includes('/r-sv/delete-preview'))return {success:true,data:{count:3,version:3,members:[{friendId:'a',customerId:'1'},{friendId:'b',customerId:null},{friendId:'c',customerId:'3'}]}}
      return {success:true,data:SETTINGS}
    })
    await render('ranks')
    await click(byLabel('ランク「シルバー」のその他操作'))
    await click(byText('ランクを削除する'))
    expect(document.body.textContent).toContain('このランクには会員が 3 人います。')
  })

  it('いちばん下のランクの削除は押せず、理由を出す', async () => {
    await render('ranks')
    await click(byLabel('ランク「ブロンズ」のその他操作'))
    const item = buttons().find((b) => b.textContent?.includes('ランクを削除する'))
    expect(item).toBeTruthy()
    expect(item!.hasAttribute('disabled') || item!.getAttribute('aria-disabled') === 'true').toBe(true)
    expect(document.body.textContent).toContain('いちばん下のランクは削除できません')
  })

  it('ライフタイム：「…」の編集で直し、まとめて保存する', async () => {
    await render('lifetime')
    expect(host.textContent).toContain('最上位')
    expect(host.textContent).toContain('未設定')
    await click(byLabel('節目「なかよし」のその他操作'))
    await click(byText('編集する'))
    const title = Array.from(document.querySelectorAll('input')).find((input) => input.value === 'なかよし')
    expect(title).toBeTruthy()
    await act(async () => { fireEvent.change(title!, { target: { value: 'はじめまして' } }) })
    await click(byText('決める'))
    expect(host.textContent).toContain('はじめまして')
    fetchApi.mockImplementationOnce(async () => ({ success: true, data: SETTINGS }))
    await click(buttons().find((b) => b.textContent?.includes('保存して EC へ同期する')))
    const call = fetchApi.mock.calls.find(([path, options]) => path === '/api/nen/lifetime-milestones' && options?.method === 'PUT')
    expect(call).toBeTruthy()
    expect(JSON.parse(call![1].body).milestones[0]).toEqual({ id: 'm1', thresholdYen: 50000, title: 'はじめまして', notifyOnReach: true })
    expect(notifySaved).toHaveBeenCalledOnce()
    expect(notifySaved).toHaveBeenCalledWith('節目を保存しました。')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('ECへの同期は失敗')
    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('節目を保存しました。')
  })

  it('ランク：名前を消して保存すると、口を呼ばずその行の名前の欄が赤くなり、そこへ移る', async () => {
    await render('ranks')
    const name = host.querySelector('input[aria-label="ランク名 1"]') as HTMLInputElement
    await act(async () => { fireEvent.change(name, { target: { value: '' } }) })
    fetchApi.mockClear()
    await click(buttons().find((b) => b.textContent?.includes('保存して EC へ同期')))
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(fetchApi.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false)
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById('rank-name-0-error')?.textContent).toBe('ランク名を入れるか、行を削除してください。')
    expect(document.activeElement).toBe(name)
  })

  it('ランク未設定で節目を保存したら同期できない理由を知らせる', async () => {
    const empty = { ...SETTINGS, ranks: [], rules: null }
    fetchApi.mockImplementation(async (path: string) => path === '/api/nen/lifetime-milestones'
      ? { success: true, data: { ...empty, sync: { status: 'failed', error: 'ランクが未設定です。初期ランクを作成してください' } } }
      : { success: true, data: empty })
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="lifetime" status="ready" settings={empty} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />) })
    await settle()
    await click(byLabel('節目「なかよし」のその他操作'))
    await click(byText('編集する'))
    const title = document.getElementById('milestone-title') as HTMLInputElement
    await act(async () => { fireEvent.change(title, { target: { value: 'はじめまして' } }) })
    await click(byText('決める'))
    await click(buttons().find((b) => b.textContent?.includes('保存して EC へ同期する')))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('ランクが未設定')
  })

  it('ライフタイム：称号を消して決めると、窓は閉じず称号の欄が赤くなり、そこへ移る', async () => {
    await render('lifetime')
    await click(byLabel('節目「なかよし」のその他操作'))
    await click(byText('編集する'))
    const title = document.getElementById('milestone-title') as HTMLInputElement
    await act(async () => { fireEvent.change(title, { target: { value: '' } }) })
    await click(byText('決める'))
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(document.getElementById('milestone-title-error')?.textContent).toBe('称号を入れてください。')
    expect(title.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(title)
  })

  it('統括の operator は会員設定を変更できる', async () => {
    role.value = verifiedStaffRole('staff')
    const identity = readStaffIdentity()!
    await act(async () => { rememberStaffIdentity({ ...identity, hqRole: 'operator' }) })
    await render('ranks')
    expect(byText('保存して EC へ同期')?.getAttribute('aria-disabled')).not.toBe('true')
    expect(host.textContent).not.toContain('閲覧のみで見ています')
  })

  it.each(['viewer', 'staff'])('%s は変更操作を理由付きでロックし、CSVは使える', async (userRole) => {
    role.value = verifiedStaffRole(userRole)
    await render('ranks')
    expect(host.textContent).toContain('オーナーか管理者')
    for (const text of ['ランクを足す', 'もう一度同期', 'キャンセル', '保存して EC へ同期']) {
      const button = byText(text)
      expect(button).toBeTruthy()
      expect(button?.getAttribute('aria-disabled')).toBe('true')
    }
    expect(byText('CSVで書き出す')).toBeTruthy()
    // 閲覧のみの欄は読み取り専用（disabled にはせず値は読めるようにする）。
    const inputs = Array.from(host.querySelectorAll('input'))
    expect(inputs.length).toBeGreaterThan(0)
    expect(inputs.every((input) => input.readOnly && !input.disabled)).toBe(true)
    await act(async () => { root.render(<MembersV8 accountId="acc-1" tab="lifetime" status="ready" settings={SETTINGS} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />) })
    await settle()
    expect(byText('＋ 節目を足す')?.getAttribute('aria-disabled')).toBe('true')
    expect(byLabel('節目「なかよし」のその他操作')).toBeTruthy()
  })
})

afterEach(() => { verifiedStaffRole(null) })
