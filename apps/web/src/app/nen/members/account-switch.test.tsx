// @vitest-environment happy-dom
/*
 * DEEP-21: NEN会員のランク設定・ライフタイムで、アカウントAを編集したまま
 * Bへ切り替えたとき、Aの下書き（AのIDと編集内容）がBへ保存されないことを確かめる。
 * 監査の再現: audit-reports reproductions/audit-deep-rank-account.test.tsx
 *
 * 修正後の期待：切替の瞬間に下書きとdirtyは破棄され（破棄したことは画面へ出す）、
 * Bの設定だけが表示される。未保存ではないので保存はできず、AのIDはBへ送られない。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NenRankSettingsData } from '@/lib/nen-ranks-api'

const m = vi.hoisted(() => ({ ranks: vi.fn(), milestones: vi.fn(), resync: vi.fn(), settings: vi.fn(), tagUses: vi.fn() }))
vi.mock('@/lib/nen-ranks-api', async (original) => ({
  ...await original<typeof import('@/lib/nen-ranks-api')>(),
  nenRanksApi: { saveRanks: m.ranks, saveMilestones: m.milestones, resync: m.resync, settings: m.settings, tagUses: m.tagUses },
}))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ status: 'loading', stale: false, data: null }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }))

import MembersV8 from '@/v8/nen-members/members'
import LifetimeTab from '@/v8/nen-members/lifetime'

const settings = (account: string): NenRankSettingsData => ({
  ranks: [{ id: `rank-${account}`, key: 'regular', name: `${account}ランク`, annualThresholdYen: 0, mileRatePercent: 1, tagId: `tag-${account}`, tagName: `${account}タグ`, memberCount: 0 }],
  milestones: [{ id: `milestone-${account}`, thresholdYen: 1000, title: `${account}称号`, benefitKind: null, benefitNote: null, notifyOnReach: false, reachedCount: 0 }],
  rules: null,
  kpis: { members: 0, annualTotalYen: 0, lifetimeTotalYen: 0, balanceTotal: 0, usedThisMonth: 0, byRank: {} },
})
/** 店ごとに作り直す外枠ごと置く。 */
function RankSettingsTab({ accountId, settings: value, status, onSaved, onRetry }: Omit<ReturnType<typeof common>, 'status'> & { accountId: string; settings: NenRankSettingsData | null; status: 'ready' | 'loading' }) {
  return <MembersV8 accountId={accountId} settings={value} status={status} onSaved={onSaved} onRetry={onRetry} tab="ranks" onChangeTab={() => {}} />
}
const saveButton = () => screen.getByRole('button', { name: '保存して EC へ同期' }) as HTMLButtonElement
/** 保存を押し、確かめの窓で決める。 */
const saveThroughDialog = async () => {
  fireEvent.click(saveButton())
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await flush()
}
const flush = () => act(async () => { await Promise.resolve() })
const common = () => ({ status: 'ready' as const, onSaved: vi.fn(), onRetry: vi.fn(), readonly: false, onTopBand: vi.fn() })

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  m.ranks.mockResolvedValue({ success: false, error: 'mock-stop' })
  m.milestones.mockResolvedValue({ success: false, error: 'mock-stop' })
  m.tagUses.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
})

describe('DEEP-21 ランク設定タブ', () => {
  it('保存中にA→B→Aと切り替えても、古いAの保存結果で新しい入力を消さない', async () => {
    const props = common()
    let finish!: (value: unknown) => void
    m.ranks.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const v = render(<RankSettingsTab {...props} accountId="A" settings={settings('A')} />)
    await flush()
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'Aの前の編集' } })
    await saveThroughDialog()
    expect(m.ranks).toHaveBeenCalledOnce()
    v.rerender(<RankSettingsTab {...props} accountId="B" settings={settings('B')} />)
    await flush()
    v.rerender(<RankSettingsTab {...props} accountId="A" settings={settings('A')} />)
    await flush()
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'Aの新しい編集' } })
    await act(async () => finish({ success: true, data: settings('A') }))
    expect(props.onSaved).not.toHaveBeenCalled()
    expect((screen.getByLabelText('ランク名 1') as HTMLInputElement).value).toBe('Aの新しい編集')
    expect(saveButton().disabled).toBe(false)
    await saveThroughDialog()
    expect(m.ranks).toHaveBeenLastCalledWith('A', expect.arrayContaining([expect.objectContaining({ id: 'rank-A', name: 'Aの新しい編集' })]))
  })
  it('Aを編集したままBへ切り替えると下書きは破棄され、Bの設定が出る。Aの内容はBへ送れない', async () => {
    const props = common()
    const v = render(<RankSettingsTab {...props} accountId="A" settings={settings('A')} />)
    await flush()
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'A編集中' } })

    v.rerender(<RankSettingsTab {...props} accountId="B" settings={settings('B')} />)
    await flush()

    // 表示はBのランク。Aの編集内容は残らない
    expect((screen.getByLabelText('ランク名 1') as HTMLInputElement).value).toBe('Bランク')

    // 未保存ではないので保存は無効。AのIDをBへ送らない
    expect(saveButton().disabled).toBe(true)
    fireEvent.click(saveButton())
    await flush()
    expect(m.ranks).not.toHaveBeenCalled()
  })

  it('同じアカウントでの編集と保存は従来どおり動く', async () => {
    const props = common()
    render(<RankSettingsTab {...props} accountId="A" settings={settings('A')} />)
    await flush()
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'A編集中' } })
    await saveThroughDialog()
    expect(m.ranks).toHaveBeenCalledWith('A', expect.arrayContaining([expect.objectContaining({ id: 'rank-A', name: 'A編集中' })]))
  })

  it('保存応答には編集元のアカウントが付く（親は別アカウントへ切替済みなら捨てられる）', async () => {
    const props = common()
    m.ranks.mockResolvedValueOnce({ success: true, data: settings('A') })
    render(<RankSettingsTab {...props} accountId="A" settings={settings('A')} />)
    await flush()
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'A編集中' } })
    await saveThroughDialog()
    expect(props.onSaved).toHaveBeenCalledWith('A', expect.anything())
  })

  it('確かめの窓を開いたまま店を替えると窓は消え、前の店の一覧も保存も残らない', async () => {
    const props = common()
    let answer!: (value: unknown) => void
    m.tagUses.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const v = render(<RankSettingsTab {...props} accountId="A" settings={settings('A')} />)
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'A編集中' } })
    fireEvent.click(saveButton())
    await flush()
    expect(m.tagUses).toHaveBeenCalledWith('A', [])
    v.rerender(<RankSettingsTab {...props} accountId="B" settings={settings('B')} />)
    await act(async () => answer({ success: true, data: { items: [{ kind: 'scenario', id: 's', name: 'Aのシナリオ' }], total: 1 } }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Aのシナリオ')).toBeNull()
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'B編集中' } })
    fireEvent.click(saveButton())
    await flush()
    expect(m.tagUses).toHaveBeenLastCalledWith('B', [])
    expect(m.ranks).not.toHaveBeenCalled()
  })

  it('保存の前の版の確かめを待つ間に店を替えたら、前の店へ保存しない', async () => {
    const props = common()
    const rules = { yearStartMonth: 1, applyOnReach: 'immediate', keepUntil: 'year_end', countOrders: 'paid', version: 4, syncStatus: 'synced' as const, syncError: null, syncedAt: null, updatedAt: '2026-10-11T00:00:00Z' }
    const withRules = { ...settings('A'), rules }
    let latest!: (value: unknown) => void
    m.settings.mockImplementationOnce(() => new Promise(resolve => { latest = resolve }))
    const v = render(<RankSettingsTab {...props} accountId="A" settings={withRules} />)
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'A編集中' } })
    await saveThroughDialog()
    expect(m.settings).toHaveBeenCalledWith('A')
    v.rerender(<RankSettingsTab {...props} accountId="B" status="loading" settings={null} />)
    await act(async () => latest({ success: true, data: withRules }))
    expect(m.ranks).not.toHaveBeenCalled()
  })
})

describe('DEEP-21 ライフタイムタブ', () => {
  it('Aを編集したままBへ切り替えると下書きは破棄され、Aの節目はBへ送れない', async () => {
    const props = common()
    const v = render(<LifetimeTab {...props} accountId="A" settings={settings('A')} />)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: '節目「A称号」のその他操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '編集する' }))
    fireEvent.change(screen.getByLabelText('称号'), { target: { value: 'A編集中' } })

    v.rerender(<LifetimeTab {...props} accountId="B" settings={settings('B')} />)
    await flush()

    expect(screen.getByText('B称号')).toBeTruthy()
    await waitFor(() => expect(screen.queryByDisplayValue('A編集中')).toBeNull())
    expect(screen.getByText(/保存していない変更は破棄しました/)).toBeTruthy()

    const saveButton = screen.getByRole('button', { name: /保存/ }) as HTMLButtonElement
    expect(saveButton.disabled).toBe(true)
    fireEvent.click(saveButton)
    await flush()
    expect(m.milestones).not.toHaveBeenCalled()
  })
})
