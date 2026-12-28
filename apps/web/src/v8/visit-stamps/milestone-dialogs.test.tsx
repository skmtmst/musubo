// @vitest-environment happy-dom
/* 案Aの店の窓：失効は1枚ずつ・最初は未選択。旧ルールの返却分は2つの使い方を未選択で並べ、断る理由を出す。 */
import React from 'react'
import { act, cleanup, fireEvent, getDefaultNormalizer, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VisitStampIssuedCard } from '@line-crm/shared'
import { LEGACY_REASON_EXAMPLE, LEGACY_TRANSFER_EXPIRED, LEGACY_USE_EXPIRED, LegacyCorrectionDialog, MilestoneRevokeDialog, legacyChoiceNotes, revocableCards, revokeCardNote } from './milestone-dialogs'
import { MilestoneNotices, MilestoneSummaryTable } from './milestone-summary'
import { MILESTONE_REVOKE_CONFIRM } from './milestone'

afterEach(cleanup)
const frame = () => act(async () => { await new Promise((r) => requestAnimationFrame(r)) })

const group = (stamps: number, status: VisitStampIssuedCard['rewardGroups'][number]['status']) => ({ stamps, rewards: [{ id: `r${stamps}`, name: `特典${stamps}`, stamps }], status, selectedRewardId: null, redemptionId: null })
const issued = (id: string, ordinal: number, extra: Partial<VisitStampIssuedCard> = {}): VisitStampIssuedCard => ({
  cardId: 'card', editionId: 'e', issuedCardId: id, ordinal, progress: 3, slotCount: 20, balance: 3, expiresAt: '2027-03-31T15:00:00.000Z',
  issuedAt: '2026-04-01T01:00:00.000Z', status: 'open', revision: 1, rewardGroups: [group(5, 'unreached')], ...extra,
})
const current = issued('issued-2', 2)
const previous = issued('issued-1', 1, { status: 'closed', progress: 20, rewardGroups: [group(5, 'used'), group(10, 'available')] })
const usedUp = issued('issued-0', 0, { status: 'closed', rewardGroups: [group(5, 'used')] })
const revoked = issued('issued-r', 3, { status: 'revoked', rewardGroups: [group(5, 'available')] })

describe('失効させるカード', () => {
  it('今のカードと、使える特典が残る前のカードだけを選択肢にする', () => {
    expect(revocableCards(current, [previous, usedUp, revoked]).map((c) => c.issuedCardId)).toEqual(['issued-2', 'issued-1'])
    expect(revokeCardNote(previous)).toBe('発行 2026年4月1日・使える特典 1件・有効期限 2027年4月1日')
  })

  it('最初は何も選ばず、選ばずに押すと理由を出して失効させない。選んだ1枚の発行IDだけを渡す', async () => {
    const onRevoke = vi.fn()
    render(<MilestoneRevokeDialog open friendName="山田" currentIssuedCardId="issued-2" cards={[current, previous]} busy={false} onCancel={() => {}} onRevoke={onRevoke} />)
    expect(screen.getByText(new RegExp(MILESTONE_REVOKE_CONFIRM))).toBeTruthy()
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios).toHaveLength(2)
    expect(radios.every((r) => !r.checked)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '失効させる' }))
    await frame()
    expect(onRevoke).not.toHaveBeenCalled()
    expect(document.getElementById('vs-revoke-card-error')?.textContent).toBe('失効させるカードを選んでください。')
    expect(screen.getByText('失効できません。失効させるカードを選んでください。')).toBeTruthy()
    expect(radios.every((r) => r.getAttribute('aria-invalid') === 'true')).toBe(true)
    fireEvent.click(radios[1]!)
    fireEvent.click(screen.getByRole('button', { name: '失効させる' }))
    await frame()
    expect(onRevoke).toHaveBeenCalledWith('issued-1')
  })

  it('カードが1枚だけでも、どのカードかを見せる', () => {
    render(<MilestoneRevokeDialog open friendName="山田" currentIssuedCardId="issued-2" cards={[current]} busy={false} onCancel={() => {}} onRevoke={() => {}} />)
    expect(screen.getByText(/2枚目のカード（今のカード）/)).toBeTruthy()
  })
})

describe('旧ルールの返却分', () => {
  const rewards = [{ id: 'old5', name: 'ドリンク', stamps: 5 }, { id: 'old30', name: '食事券', stamps: 30 }]

  it('2つの使い方を未選択で並べ、どうなるかを1行ずつ書く', () => {
    render(<LegacyCorrectionDialog open friendName="山田" count={5} rewards={rewards} busy={false} onCancel={() => {}} onTransfer={() => {}} onUse={() => {}} />)
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios.map((r) => r.value)).toEqual(['transfer', 'use'])
    expect(radios.every((r) => !r.checked)).toBe(true)
    expect(screen.getByText(legacyChoiceNotes(5).transfer)).toBeTruthy()
    expect(screen.getByText(legacyChoiceNotes(5).use)).toBeTruthy()
    expect(screen.getByText('来店回数と初回ボーナスは増えません')).toBeTruthy()
  })

  it('使い方を選ばずに［決める］を押すと、「決められません。」の1行を出して何も渡さない', () => {
    const onTransfer = vi.fn(), onUse = vi.fn()
    render(<LegacyCorrectionDialog open friendName="山田" count={5} rewards={rewards} busy={false} onCancel={() => {}} onTransfer={onTransfer} onUse={onUse} />)
    fireEvent.click(screen.getByRole('button', { name: '決める' }))
    expect(screen.getByText('決められません。返った分の使い方を選んでください。')).toBeTruthy()
    expect(onTransfer).not.toHaveBeenCalled()
    expect(onUse).not.toHaveBeenCalled()
  })

  it('今のカードへ移すときは個数と理由だけを渡す', async () => {
    const onTransfer = vi.fn()
    const onUse = vi.fn()
    render(<LegacyCorrectionDialog open friendName="山田" count={5} rewards={rewards} busy={false} onCancel={() => {}} onTransfer={onTransfer} onUse={onUse} />)
    fireEvent.click(screen.getByRole('button', { name: '決める' }))
    await frame()
    expect(document.getElementById('vs-legacy-choice-error')?.textContent).toBe('使い方を選んでください。')
    fireEvent.click(screen.getByRole('radio', { name: /今のカードへ移す/ }))
    fireEvent.change(document.getElementById('vs-legacy-reason') as HTMLInputElement, { target: { value: '取消分を移す' } })
    fireEvent.click(screen.getByRole('button', { name: '決める' }))
    await frame()
    expect(onTransfer).toHaveBeenCalledWith({ count: 5, reason: '取消分を移す' })
    expect(onUse).not.toHaveBeenCalled()
  })

  it('旧特典として使うときは特典と暗証番号が要る', async () => {
    const onUse = vi.fn()
    render(<LegacyCorrectionDialog open friendName="山田" count={5} rewards={rewards} busy={false} onCancel={() => {}} onTransfer={() => {}} onUse={onUse} />)
    fireEvent.click(screen.getByRole('radio', { name: /旧特典として使う/ }))
    fireEvent.change(document.getElementById('vs-legacy-reason') as HTMLInputElement, { target: { value: '旧特典を使う' } })
    fireEvent.click(screen.getByRole('button', { name: '決める' }))
    await frame()
    expect(onUse).not.toHaveBeenCalled()
    expect(document.getElementById('vs-legacy-pin-error')?.textContent).toBe('暗証番号は4桁の数字で入れてください。')
    // 選ぶ欄の誤りは欄の下に1回だけ出す（欄の中と外で重ねない）。
    expect(screen.getAllByText('使う旧特典を選んでください。')).toHaveLength(1)
  })

  it('理由の例文は選んだ使い方に合わせる', () => {
    render(<LegacyCorrectionDialog open friendName="山田" count={5} rewards={rewards} busy={false} onCancel={() => {}} onTransfer={() => {}} onUse={() => {}} />)
    const reason = document.getElementById('vs-legacy-reason') as HTMLInputElement
    expect(reason.placeholder).toBe(LEGACY_REASON_EXAMPLE.transfer)
    fireEvent.click(screen.getByRole('radio', { name: /旧特典として使う/ }))
    expect(reason.placeholder).toBe(LEGACY_REASON_EXAMPLE.use)
  })

  it('サーバーが断った理由をそのまま出す', () => {
    render(<LegacyCorrectionDialog open friendName="山田" count={5} rewards={rewards} busy={false} error="期限が切れているため移せません" onCancel={() => {}} onTransfer={() => {}} onUse={() => {}} />)
    expect(screen.getByText('期限が切れているため移せません')).toBeTruthy()
  })
})

describe('店の今のカード', () => {
  const wallet = { cardId: 'card', friendId: 'f', balance: 3, earnedTotal: 3, expiresAt: null, rewardRule: 'milestone' as const, issuedCardId: 'issued-2', ordinal: 2, progress: 3, slotCount: 20, issuedStatus: 'open' as const, rewardGroups: [group(5, 'unreached')], previousCards: [previous], hasMorePreviousCards: true }
  const rows = [
    { friendId: 'f1', friendName: '山田', wallet, previousCards: [previous, usedUp] },
    { friendId: 'f2', friendName: '鈴木', wallet: { ...wallet, issuedStatus: 'full' as const }, previousCards: null },
  ]

  it('人ごとに同じ列で並べ、前のカードは最後まで読んだ数、読めなければ数を出さない', () => {
    render(<MilestoneSummaryTable rows={rows} canManage onRevoke={() => {}} />)
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['誰に', 'カード', '特典', '前のカード', '操作'])
    const [, first, second] = screen.getAllByRole('row')
    expect(first!.textContent).toContain('2枚目　3 / 20')
    expect(first!.textContent).toContain('使える特典 1件')
    expect(second!.textContent).toContain('数を確認できません')
    expect(screen.queryByText(/以上/)).toBeNull()
  })

  it('失効は行の「…」の中にだけ置き、閲覧のみには出さない', async () => {
    const onRevoke = vi.fn()
    const { rerender } = render(<MilestoneSummaryTable rows={rows.slice(0, 1)} canManage onRevoke={onRevoke} />)
    expect(screen.queryByRole('button', { name: 'カードを失効させる' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /操作/ }))
    await frame()
    fireEvent.click(screen.getByRole('menuitem', { name: 'カードを失効させる' }))
    expect(onRevoke).toHaveBeenCalledWith('f1')
    rerender(<MilestoneSummaryTable rows={rows.slice(0, 1)} canManage={false} onRevoke={onRevoke} />)
    expect(screen.queryByRole('menuitem', { name: 'カードを失効させる' })).toBeNull()
  })

  it('満杯と処理中の帯は、どの人のことか名前を入れ、処理中は［続ける］で同じ操作を進める', () => {
    const onResume = vi.fn()
    const { container, rerender } = render(<MilestoneNotices rows={rows.slice(0, 1)} pending={[]} resumingId={null} onResume={onResume} />)
    expect(container.innerHTML).toBe('')
    rerender(<MilestoneNotices rows={rows} pending={[{ friendId: 'f1', operation: { id: 'op1', status: 'pending', total: -300, applied: -120 } }]} resumingId={null} onResume={onResume} />)
    expect(screen.getByText('鈴木さん：ゴールしました！')).toBeTruthy()
    expect(screen.getByText(/^処理中：山田さんの操作（120 \/ 300）。［続ける］で進めます$/)).toBeTruthy()
    expect(screen.queryByText(/要確認/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '続ける' }))
    expect(onResume).toHaveBeenCalledWith('f1', 'op1')
  })

  it('スマホ幅では横長の表にせず縦に並べて個数と特典の状態と失効の操作を出す', async () => {
    const original = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 640px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia
    try {
      const onRevoke = vi.fn()
      render(<MilestoneSummaryTable rows={rows.slice(0, 1)} canManage onRevoke={onRevoke} />)
      expect(screen.queryByRole('table')).toBeNull()
      const region = screen.getByRole('region', { name: '今のカード' })
      expect(within(region).getByText('山田さん')).toBeTruthy()
      expect(within(region).getByText('2枚目　3 / 20', { collapseWhitespace: false })).toBeTruthy()
      expect(within(region).getByText('5個　あと2個', { collapseWhitespace: false })).toBeTruthy()
      expect(within(region).getByText('前のカード：使える特典 1件')).toBeTruthy()
      fireEvent.click(within(region).getByRole('button', { name: /操作/ }))
      await frame()
      fireEvent.click(screen.getByRole('menuitem', { name: 'カードを失効させる' }))
      expect(onRevoke).toHaveBeenCalledWith('f1')
    } finally {
      window.matchMedia = original
    }
  })
})

describe('確定した見本との形合わせ', () => {
  const rewards = [{ id: 'old-r1', name: '旧デザート', stamps: 5 }]
  it('失効の確かめは、ほかの削除の確かめと同じ見出し（赤い帯の箱に入れない）', () => {
    const card = { cardId: 'c', editionId: 'e', issuedCardId: 'issued-2', ordinal: 2, progress: 3, slotCount: 20, balance: 3, expiresAt: null, issuedAt: '2026-11-02T00:00:00Z', status: 'open' as const, revision: 1, rewardGroups: [] }
    render(<MilestoneRevokeDialog open friendName="山田" currentIssuedCardId="issued-2" cards={[card]} busy={false} onCancel={() => {}} onRevoke={() => {}} />)
    expect(screen.getByRole('alertdialog', { name: 'カードを失効させますか？' })).toBeTruthy()
    expect(document.querySelector('[data-qa-dialog-callout]')).toBeNull()
  })
  it('旧カードの期限が過ぎていれば、移すも使うも初めから選べず、それぞれの理由を出す', () => {
    render(<LegacyCorrectionDialog open friendName="山田" count={5} expiresAt="2000-01-01T00:00:00.000Z" rewards={rewards} busy={false} onCancel={() => {}} onTransfer={() => {}} onUse={() => {}} />)
    expect((screen.getByRole('radio', { name: /今のカードへ移す/ }) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText(LEGACY_TRANSFER_EXPIRED)).toBeTruthy()
    expect((screen.getByRole('radio', { name: /旧特典として使う/ }) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText(LEGACY_USE_EXPIRED)).toBeTruthy()
  })
  it('選べる使い方が1つも無い時は、理由の欄と［決める］を出さず、下に操作を置かず右上の×で閉じる。返った数は0と書かない', () => {
    const onCancel = vi.fn()
    render(<LegacyCorrectionDialog open friendName="山田" count={10} transferable={0} expired rewards={rewards} busy={false} onCancel={onCancel} onTransfer={() => {}} onUse={() => {}} />)
    expect(screen.queryByRole('button', { name: '決める' })).toBeNull()
    expect(screen.queryByLabelText(/理由/)).toBeNull()
    expect(document.body.textContent).not.toContain('返った0個')
    expect(screen.getByText(/返った10個の扱いを選びます/)).toBeTruthy()
    const footer = document.querySelector('[data-window-actions]') as HTMLElement
    expect(within(footer).queryAllByRole('button')).toHaveLength(0)
    fireEvent.click(document.querySelector('[data-close-control]') as HTMLElement)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
  it('片方でも選べる時は、理由の欄と［決める］を出す', () => {
    render(<LegacyCorrectionDialog open friendName="山田" count={5} transferable={0} rewards={rewards} busy={false} onCancel={() => {}} onTransfer={() => {}} onUse={() => {}} />)
    expect(screen.getByRole('button', { name: '決める' })).toBeTruthy()
    expect(screen.getByLabelText(/理由/)).toBeTruthy()
    expect(within(document.querySelector('[data-window-actions]') as HTMLElement).queryByRole('button', { name: '閉じる' })).toBeNull()
  })
  it('期限前なら移すを選べる', () => {
    render(<LegacyCorrectionDialog open friendName="山田" count={5} expiresAt="2999-01-01T00:00:00.000Z" rewards={rewards} busy={false} onCancel={() => {}} onTransfer={() => {}} onUse={() => {}} />)
    expect((screen.getByRole('radio', { name: /今のカードへ移す/ }) as HTMLInputElement).disabled).toBe(false)
    expect(screen.queryByText(LEGACY_TRANSFER_EXPIRED)).toBeNull()
    expect((screen.getByRole('radio', { name: /旧特典として使う/ }) as HTMLInputElement).disabled).toBe(false)
    expect(screen.queryByText(LEGACY_USE_EXPIRED)).toBeNull()
  })
})
