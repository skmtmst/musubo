// @vitest-environment happy-dom
/* 案Aの店の窓：失効は1枚ずつ・最初は未選択。旧ルールの返却分は2つの使い方を未選択で並べ、断る理由を出す。 */
import React from 'react'
import { act, cleanup, fireEvent, getDefaultNormalizer, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VisitStampIssuedCard } from '@line-crm/shared'
import { LegacyCorrectionDialog, MilestoneRevokeDialog, legacyChoiceNotes, revocableCards, revokeCardNote } from './milestone-dialogs'
import { MilestoneFullNotice, MilestonePendingNotice, MilestoneSummary } from './milestone-summary'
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
  })

  it('サーバーが断った理由をそのまま出す', () => {
    render(<LegacyCorrectionDialog open friendName="山田" count={5} rewards={rewards} busy={false} error="期限が切れているため移せません" onCancel={() => {}} onTransfer={() => {}} onUse={() => {}} />)
    expect(screen.getByText('期限が切れているため移せません')).toBeTruthy()
  })
})

describe('店の今のカード', () => {
  const wallet = { cardId: 'card', friendId: 'f', balance: 3, earnedTotal: 3, expiresAt: null, rewardRule: 'milestone' as const, issuedCardId: 'issued-2', ordinal: 2, progress: 3, slotCount: 20, issuedStatus: 'open' as const, rewardGroups: [group(5, 'unreached')], previousCards: [previous], hasMorePreviousCards: false }

  it('「山田さん　2枚目　3 / 20」と前のカードで使える特典を出し、閲覧のみには失効を出さない', () => {
    const { rerender } = render(<MilestoneSummary friendName="山田" wallet={wallet} canManage onRevoke={() => {}} />)
    expect(screen.getByText('山田さん　2枚目　3 / 20', { normalizer: getDefaultNormalizer({ collapseWhitespace: false }) })).toBeTruthy()
    expect(screen.getByText('前のカードで使える特典 1件')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'カードを失効させる' })).toBeTruthy()
    rerender(<MilestoneSummary friendName="山田" wallet={wallet} canManage={false} onRevoke={() => {}} />)
    expect(screen.queryByRole('button', { name: 'カードを失効させる' })).toBeNull()
  })

  it('満杯のときだけゴールの帯、処理中のときだけ［続ける］', () => {
    const onResume = vi.fn()
    const { container, rerender } = render(<MilestoneFullNotice wallet={{ issuedStatus: 'open' }} />)
    expect(container.innerHTML).toBe('')
    rerender(<MilestoneFullNotice wallet={{ issuedStatus: 'full' }} />)
    expect(screen.getByText('ゴールしました！')).toBeTruthy()
    rerender(<MilestonePendingNotice operation={{ status: 'pending', total: -300, applied: -120 }} busy={false} onResume={onResume} />)
    expect(screen.getByText(/120 \/ 300/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '続ける' }))
    expect(onResume).toHaveBeenCalled()
    rerender(<MilestonePendingNotice operation={{ status: 'completed', total: 300, applied: 300 }} busy={false} onResume={onResume} />)
    expect(screen.queryByRole('button', { name: '続ける' })).toBeNull()
  })
})
