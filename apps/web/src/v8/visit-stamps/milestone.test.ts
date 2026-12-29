import { describe, expect, it } from 'vitest'
import type { VisitStampIssuedCard, VisitStampRewardGroup } from '@line-crm/shared'
import {
  MILESTONE_FULL_NOTE, fullCardText, isMilestone, issuedCardLine, operationText, previousCardsInlineText, previousCardsText, previousUsableCount, rewardGroupText, unavailableText,
} from './milestone'

const group = (stamps: number, status: VisitStampRewardGroup['status'], rewards = [{ id: 'r' + stamps, name: '特典' + stamps, stamps }], selectedRewardId: string | null = null): VisitStampRewardGroup =>
  ({ stamps, status, rewards, selectedRewardId, redemptionId: null })
const issued = (status: VisitStampIssuedCard['status'], groups: VisitStampRewardGroup[]): VisitStampIssuedCard =>
  ({ cardId: 'c', editionId: 'e', issuedCardId: 'i', ordinal: 1, progress: 20, slotCount: 20, balance: 20, expiresAt: null, issuedAt: '2026-12-01T00:00:00Z', status, revision: 0, rewardGroups: groups })

describe('紙のカードと同じ決まりの表示の言葉', () => {
  it('紙のカードと同じ決まりのカードだけを見分け、古い決まりのカードは見分けない', () => {
    expect(isMilestone({ rewardRule: 'milestone' })).toBe(true)
    expect(isMilestone({ rewardRule: 'balance' })).toBe(false)
    expect(isMilestone({})).toBe(false)
  })

  it('何枚目と今の数をサーバーの値のまま出し、欠けていれば出さない', () => {
    expect(issuedCardLine({ ordinal: 2, progress: 3, slotCount: 20 })).toBe('2枚目　3 / 20')
    expect(issuedCardLine({ ordinal: 2, slotCount: 20 })).toBeNull()
  })

  it('マスの特典は状態ごとの言葉にし、使用済みでもスタンプの数を引かない', () => {
    expect(rewardGroupText(group(15, 'unreached'), 10)).toEqual({ title: '15個の特典', note: 'あと5個' })
    expect(rewardGroupText(group(10, 'available', [{ id: 'a', name: 'ドリンク', stamps: 10 }, { id: 'b', name: 'お菓子', stamps: 10 }]), 10).note).toBe('1つ選んで使えます')
    expect(rewardGroupText(group(5, 'available'), 10).note).toBe('使えます')
    expect(rewardGroupText(group(10, 'selected', [{ id: 'a', name: 'ドリンク', stamps: 10 }, { id: 'b', name: 'お菓子', stamps: 10 }], 'b'), 10).note).toBe('お菓子を選んでいます')
    expect(rewardGroupText(group(5, 'used'), 10).note).toBe('使用済み')
    expect(rewardGroupText(group(5, 'expired'), 10).note).toBe('期限切れ')
  })

  it('満杯のときだけ、最後の特典か次のスタンプで新しいカードになると知らせる', () => {
    expect(fullCardText({ issuedStatus: 'full' })).toEqual({ title: 'ゴールしました！', note: MILESTONE_FULL_NOTE })
    expect(fullCardText({ issuedStatus: 'open' })).toBeNull()
    expect(fullCardText(issued('closed', []))).toBeNull()
  })

  it('前のカードで使える特典は、使えるものと選んでいるものだけを数える', () => {
    const sample = [issued('closed', [group(10, 'available'), group(15, 'selected'), group(20, 'used'), group(5, 'expired')])]
    expect(previousUsableCount(sample)).toBe(2)
    expect(previousUsableCount(undefined)).toBe(0)
    expect(previousCardsText(sample)).toBe('使える特典 2件')
    expect(previousCardsText(null)).toBe('数を確認できません')
    expect(previousCardsInlineText(sample)).toBe('前のカードで使える特典 2件')
    expect(previousCardsInlineText(null)).toBe('前のカード：数を確認できません')
  })

  it('使えなかった余りは理由と個数を出す', () => {
    expect(unavailableText({ code: 'source_card_expired', quantity: 15 })).toBe('元のカードの期限が切れたため、余り15個は履歴にだけ残しました')
    expect(unavailableText({ code: 'source_card_revoked', quantity: 3 })).toBe('元のカードが失効しているため、余り3個は履歴にだけ残しました')
  })

  it('処理中の操作だけ待つよう知らせる', () => {
    expect(operationText({ status: 'pending' })).toMatch('処理中')
    expect(operationText({ status: 'completed' })).toBeNull()
  })
})
