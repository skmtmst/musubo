// @vitest-environment happy-dom
/** 保存の前の窓。3つの状態を取り違えず、どの状態でも保存を止めない。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import type { NenRankSettingsData } from '@/lib/nen-ranks-api'

const m = vi.hoisted(() => ({ saveRanks: vi.fn(), settings: vi.fn(), tagUses: vi.fn(), role: 'owner' as string | null }))
vi.mock('@/lib/nen-ranks-api', async (original) => ({ ...await original<typeof import('@/lib/nen-ranks-api')>(), nenRanksApi: m }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ status: 'loading', stale: false, data: null }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => m.role }))

import MembersV8 from './members'
import RankSettingsV8 from './ranks'

const SETTINGS: NenRankSettingsData = {
  ranks: [
    { id: 'gold', key: 'gold', name: 'ゴールド', annualThresholdYen: 50000, mileRatePercent: 2, tagId: 'missing', tagName: null, memberCount: 3 },
    { id: 'base', key: 'base', name: 'レギュラー', annualThresholdYen: 0, mileRatePercent: 1, tagId: 't', tagName: '[会員] ランク：レギュラー', memberCount: 6 },
  ],
  rules: null,
  milestones: [],
  kpis: { members: 9, annualTotalYen: 0, lifetimeTotalYen: 0, balanceTotal: 0, usedThisMonth: 0, byRank: {} },
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const ok = (data: unknown) => ({ success: true, data })
const dialog = () => screen.getByRole('dialog').textContent ?? ''
const confirmButton = () => screen.getByRole('button', { name: '保存する' })
async function open() {
  render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={SETTINGS} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />)
  fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'VIP' } })
  fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
  await flush()
}

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  m.role = 'owner'
  m.saveRanks.mockResolvedValue(ok({ ...SETTINGS, sync: { status: 'synced', error: null } }))
  m.tagUses.mockResolvedValue(ok({ items: [], total: 0 }))
})

describe('ランク設定を保存する前の窓', () => {
  it('種類と名前を並べ、残りは本当の総数から数える。画面の各ランクのIDと入力中の名前で調べる', async () => {
    m.tagUses.mockResolvedValue(ok({ total: 12, items: [
      { kind: 'scenario', id: 's', name: 'ご案内' }, { kind: 'automation', id: 'a', name: 'お知らせ' }, { kind: 'webhook', id: 'w', name: '連携先' },
      { kind: 'mileage', id: 'm', name: 'ゴールドのタグ' }, { kind: 'score', id: null, name: null },
    ] }))
    await open()
    expect(m.tagUses).toHaveBeenCalledWith('acc-1', [
      { id: 'gold', name: 'VIP' },
      { id: 'base', name: 'レギュラー' },
    ])
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'シナリオご案内', '自動化お知らせ', '外部連携連携先', 'マイルゴールドのタグ', 'スコア', 'ほか 7件',
    ])
    expect(m.saveRanks).not.toHaveBeenCalled()
  })

  it('タグがある行の名前変更や追加した行も、今のIDと名前で調べる', async () => {
    render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={SETTINGS} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'ランクを足す' }))
    fireEvent.change(screen.getByLabelText('ランク名 2'), { target: { value: 'プラチナ' } })
    fireEvent.change(screen.getByLabelText('しきい値 2'), { target: { value: '100000' } })
    fireEvent.change(screen.getByLabelText('マイル還元 2'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('ランク名 3'), { target: { value: 'ベーシック' } })
    fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
    await flush()
    expect(m.tagUses).toHaveBeenCalledWith('acc-1', [
      { id: 'gold', name: 'ゴールド' },
      { id: null, name: 'プラチナ' },
      { id: 'base', name: 'ベーシック' },
    ])
  })

  it('無い時だけ「いまはありません」と出す', async () => {
    await open()
    expect(dialog()).toContain('いまはありません。')
    expect(dialog()).not.toContain('確かめられませんでした')
  })

  it('調べている間は「ありません」と出さず、保存もできる', async () => {
    m.tagUses.mockReturnValue(new Promise(() => {}))
    await open()
    expect(dialog()).toContain('調べています…')
    expect(dialog()).not.toContain('いまはありません')
    fireEvent.click(confirmButton())
    await flush()
    expect(m.saveRanks).toHaveBeenCalledOnce()
  })

  it.each([
    ['通信の失敗', () => Promise.reject(new Error('x'))],
    ['失敗の応答', () => Promise.resolve({ success: false, error: 'x' })],
    ['中身が無い', () => Promise.resolve(ok(undefined))],
    ['総数が無い', () => Promise.resolve(ok({ items: [] }))],
    ['一覧だけ空', () => Promise.resolve(ok({ items: [], total: 3 }))],
    ['総数が足りない', () => Promise.resolve(ok({ items: [{ kind: 'score', id: null, name: null }], total: 0 }))],
    ['知らない種類', () => Promise.resolve(ok({ items: [{ kind: 'x', id: 'x', name: 'x' }], total: 1 }))],
  ])('%s は「確かめられませんでした」とし、もう一度調べられ、保存も止めない', async (_label, reply) => {
    m.tagUses.mockImplementationOnce(reply)
    await open()
    expect(dialog()).toContain('動くものがあるか、確かめられませんでした。')
    expect(dialog()).not.toContain('いまはありません')
    fireEvent.click(screen.getByRole('button', { name: 'もう一度調べる' }))
    await flush()
    expect(dialog()).toContain('いまはありません。')
    fireEvent.click(confirmButton())
    await flush()
    expect(m.saveRanks).toHaveBeenCalledOnce()
  })

  it('画面が描き直される前に2回続けて押しても、保存は1回だけ送る', async () => {
    m.saveRanks.mockReturnValue(new Promise(() => {}))
    await open()
    const button = confirmButton()
    act(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    await flush()
    expect(m.saveRanks).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('保存の失敗・競合による中断・成功のどの出口でも鍵が解け、次の保存を送れる', async () => {
    const rules = { yearStartMonth: 1, applyOnReach: 'immediate', keepUntil: 'year_end', countOrders: 'paid', version: 1, syncStatus: 'synced' as const, syncError: null, syncedAt: null, updatedAt: '2026-10-11T00:00:00Z' }
    const withRules: NenRankSettingsData = { ...SETTINGS, rules }
    m.settings
      .mockResolvedValueOnce(ok(withRules))
      .mockResolvedValueOnce(ok({ ...withRules, rules: { ...rules, version: 2 } }))
    m.saveRanks
      .mockResolvedValueOnce({ success: false, error: '一時的な失敗' })
      .mockResolvedValueOnce(ok({ ...withRules, sync: { status: 'synced', error: null } }))

    render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={withRules} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />)
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'VIP' } })

    // 失敗の出口：鍵が解け、もう一度試せる。
    fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
    await flush()
    fireEvent.click(confirmButton())
    await flush()
    expect(m.saveRanks).toHaveBeenCalledTimes(1)

    // 競合による中断の出口：版の確かめで止まっても鍵が解け、比較の窓から1回だけ保存できる。
    fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
    await flush()
    fireEvent.click(confirmButton())
    await flush()
    expect(m.saveRanks).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '比べてから保存' }))
    await flush()
    const forceButton = screen.getByRole('button', { name: 'この内容で保存する' })
    act(() => {
      fireEvent.click(forceButton)
      fireEvent.click(forceButton)
    })
    await flush()
    expect(m.saveRanks).toHaveBeenCalledTimes(2)

    // 成功の出口：再編集してまた保存できる。
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: 'VVIP' } })
    m.settings.mockResolvedValueOnce(ok(withRules))
    fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
    await flush()
    fireEvent.click(confirmButton())
    await flush()
    expect(m.saveRanks).toHaveBeenCalledTimes(3)
  })

  it('店が替わった後に古い返事が届いても、新しい店の保存中の鍵を解かない', async () => {
    const activeShop = { current: { id: 'acc-1' as string | null } }
    const rules = { yearStartMonth: 1, applyOnReach: 'immediate', keepUntil: 'year_end', countOrders: 'paid', version: 1, syncStatus: 'synced' as const, syncError: null, syncedAt: null, updatedAt: '2026-10-11T00:00:00Z' }
    const withConflict: NenRankSettingsData = { ...SETTINGS, rules }
    let finishA!: (value: unknown) => void
    let finishB!: (value: unknown) => void
    m.settings.mockResolvedValue(ok({ ...withConflict, rules: { ...rules, version: 2 } }))
    m.saveRanks
      .mockImplementationOnce(() => new Promise((resolve) => { finishA = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishB = resolve }))

    const view = render(
      <RankSettingsV8 activeShop={activeShop} accountId="acc-1" status="ready" settings={SETTINGS} onSaved={() => {}} onRetry={() => {}} readonly={false} onTopBand={() => {}} />,
    )
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: '店1の編集' } })
    fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
    await flush()
    fireEvent.click(confirmButton())
    await flush()
    expect(m.saveRanks).toHaveBeenCalledTimes(1)

    // 店を切り替え、新しい店で競合比較の窓を開いた状態で保存を始める。
    activeShop.current = { id: 'acc-2' }
    view.rerender(
      <RankSettingsV8 activeShop={activeShop} accountId="acc-2" status="ready" settings={withConflict} onSaved={() => {}} onRetry={() => {}} readonly={false} onTopBand={() => {}} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
    await flush()
    fireEvent.click(confirmButton())
    await flush()
    fireEvent.click(screen.getByRole('button', { name: '比べてから保存' }))
    await flush()
    const forceButton = screen.getByRole('button', { name: 'この内容で保存する' })
    fireEvent.click(forceButton)
    await flush()
    expect(m.saveRanks).toHaveBeenCalledTimes(2)

    // 店1の古い応答がここで返っても、店2の保存中の鍵は解けない。
    await act(async () => { finishA(ok(SETTINGS)) })
    expect(forceButton).toHaveProperty('disabled', true)
    act(() => { forceButton.removeAttribute('disabled'); fireEvent.click(forceButton) })
    await flush()
    expect(m.saveRanks).toHaveBeenCalledTimes(2)

    await act(async () => { finishB(ok(withConflict)) })
  })

  it('やめると保存せず、入力は残る', async () => {
    await open()
    fireEvent.click(screen.getByRole('dialog').querySelector('[data-dialog-action="secondary"]')!)
    await flush()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(m.saveRanks).not.toHaveBeenCalled()
    expect((screen.getByLabelText('ランク名 1') as HTMLInputElement).value).toBe('VIP')
  })

  it('入力に誤りがあれば窓を出さず、欄で知らせる', async () => {
    render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={SETTINGS} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />)
    fireEvent.change(screen.getByLabelText('ランク名 1'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '保存して EC へ同期' }))
    await flush()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(m.tagUses).not.toHaveBeenCalled()
  })

  it('閲覧のみでは保存を押せず、窓も調べる口も動かない', async () => {
    m.role = verifiedStaffRole('viewer')
    render(<MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={SETTINGS} onRetry={() => {}} onSaved={() => {}} onChangeTab={() => {}} />)
    const save = screen.getByRole('button', { name: /保存して EC へ同期/ })
    expect(save.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(save)
    await flush()
    expect(screen.queryByText('ランク設定を保存しますか？')).toBeNull()
    expect(m.tagUses).not.toHaveBeenCalled()
  })
})
