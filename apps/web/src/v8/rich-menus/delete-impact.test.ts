/*
 * src/v8/rich-menus/delete-impact.ts の試験。app/rich-menus/delete-impact.test.ts と同じ計算仕様を検証する。
 * 管理画面側の試験を整理したあとも計算の監視が残るように置く。中身を変えるときは両方を揃える。
 */
import { describe, expect, it } from 'vitest'
import {
  audienceReason,
  impactFromError,
  impactMatchesRequest,
  audienceText,
  blockerTexts,
  canDelete,
  nextDisplayText,
  NOT_AVAILABLE,
  recommendedActionText,
  referenceKindText,
  sameDeleteImpactRequest,
  UNKNOWN_BLOCKER_TEXT,
} from './delete-impact'

describe('表示中の人数', () => {
  it('未取得を0人にしない', () => {
    /*
     * 誰に出ているかの記録がまだ無いだけで、0人ではない。
     * 0人と書くと「消しても誰にも影響しない」と読める。
     */
    expect(audienceText({ value: null, reason: 'assignment_ledger_unavailable' })).toBe(NOT_AVAILABLE)
    expect(audienceReason({ value: null, reason: 'assignment_ledger_unavailable' }))
      .toContain('記録がまだ無い')
  })

  it('取得できた0は0人と書く', () => {
    expect(audienceText({ value: 0, reason: 'assignment_ledger_unavailable' })).toBe('0 人')
    expect(audienceReason({ value: 0, reason: 'assignment_ledger_unavailable' })).toBeNull()
  })

  it('実値はそのまま出す', () => {
    const audience = {
      value: 1842,
      state: 'partial' as const,
      reason: 'preexisting_assignments_not_backfilled' as const,
    }
    expect(audienceText(audience)).toBe('1,842 人')
    expect(audienceReason(audience)).toContain('記録開始後')
  })
})

describe('次に出るメニュー', () => {
  it('「必ずこれが出る」と言わない', () => {
    // 友だちごとの条件で決まるので、契約も guaranteedGroupId: null を返す。
    const text = nextDisplayText({
      guaranteedGroupId: null,
      reason: 'friend_specific_rules',
      candidates: [
        { groupId: 'g1', name: '通常メニュー', targetingPriority: 20, isTargetingEnabled: false, isDefaultForAll: true },
      ],
    })
    expect(text).toContain('友だちごとの条件で決まります')
    expect(text).toContain('通常メニュー')
    expect(text).not.toContain('必ず')
  })

  it('候補が無いときは人数の確かさに応じて伝える', () => {
    const next = { guaranteedGroupId: null, reason: 'friend_specific_rules' as const, candidates: [] }
    expect(nextDisplayText(next, { value: 0, state: 'available', reason: null })).toContain('表示中の友だちはいません')
    expect(nextDisplayText(next, { value: 0, state: 'partial', reason: 'preexisting_assignments_not_backfilled' })).toContain('いる場合があります')
    expect(nextDisplayText(next, { value: null, state: 'unavailable', reason: 'assignment_ledger_unavailable' })).toContain('いる場合があります')
    expect(nextDisplayText(next, { value: 1, state: 'available', reason: null })).toContain('出なくなる友だちがいます')
  })
})

describe('消せない理由', () => {
  it('内部の記号をそのまま出さない', () => {
    const texts = blockerTexts(['published', 'incoming_switches', 'operational_references'])
    for (const t of texts) expect(t).not.toMatch(/[a-z_]{4,}/)
    expect(texts[0]).toContain('先に取り下げてください')
  })

  it('何をすればよいかを言う', () => {
    expect(recommendedActionText('unpublish')).toContain('取り下げ')
    expect(recommendedActionText('review_references')).toContain('外して')
    expect(recommendedActionText('delete')).toBe('削除できます。')
  })

  it('知らない種が増えても文言を空白にしない', () => {
    // サーバが新しいブロック種を増やすと、旧画面の文言が undefined になる。
    const texts = blockerTexts(['published', 'future_new_kind' as never])
    expect(texts[0]).toContain('先に取り下げてください')
    expect(texts[1]).toBe(UNKNOWN_BLOCKER_TEXT)
    expect(texts[1]).not.toMatch(/undefined/)
    expect(texts[1].length).toBeGreaterThan(0)
  })

  it('参照元の種類を日本語で言う', () => {
    expect(referenceKindText('automation')).toBe('オートメーション')
    expect(referenceKindText('common_action')).toBe('共通アクション')
  })
})

describe('消してよいか', () => {
  const impact = (over: Record<string, unknown> = {}) =>
    ({ canDelete: true, blockers: [], ...over }) as never

  it('canDelete と blockers の両方を見る', () => {
    /*
     * どちらか一方だけだと、片方が更新されたときに押せてしまう
     * 組み合わせが残る。
     */
    expect(canDelete({ impact: impact(), busy: false })).toBe(true)
    expect(canDelete({ impact: impact({ canDelete: false }), busy: false })).toBe(false)
    expect(canDelete({ impact: impact({ blockers: ['published'] }), busy: false })).toBe(false)
  })

  it('読み込めていないときと送信中は押せない', () => {
    expect(canDelete({ impact: null, busy: false })).toBe(false)
    expect(canDelete({ impact: impact(), busy: true })).toBe(false)
  })
})

describe('409に入っている最新の影響', () => {
  const valid = {
    group: { id: 'g', accountId: 'a', name: 'n', status: 'draft' },
    currentAudience: { value: null, reason: 'assignment_ledger_unavailable' },
    nextDisplay: { guaranteedGroupId: null, reason: 'friend_specific_rules', candidates: [] },
    incomingSwitches: [], operationalReferences: [],
    lineResources: { pageCount: 0, pagesWithLineRichMenuId: 0, isDefaultForAll: false, publishing: false },
    blockers: ['incoming_switches'], canDelete: false, recommendedAction: 'review_references',
  }

  it('器に入っていても中身を取り出す', () => {
    // Workerは `{ success:false, error, data }` の形で返す。
    expect(impactFromError({ success: false, error: '使用中', data: valid })).not.toBeNull()
    expect(impactFromError(valid)).not.toBeNull()
  })

  it('形が違うものを素通ししない', () => {
    /*
     * `unknown` をそのまま入れると、次の描画で落ちる。
     * 古い「消せます」を残すより落ちるほうが悪い。
     */
    for (const bad of [null, undefined, 'x', 42, {}, { canDelete: true }, { ...valid, blockers: 'x' }]) {
      expect(impactFromError(bad)).toBeNull()
    }
  })

  it('アカウントとメニューの両方が合う影響だけを受け取る', () => {
    const request = { accountId: 'a', groupId: 'g', generation: 4 }
    expect(impactMatchesRequest(valid as never, request)).toBe(true)
    expect(impactMatchesRequest({ ...valid, group: { ...valid.group, accountId: 'other' } } as never, request))
      .toBe(false)
    expect(impactMatchesRequest({ ...valid, group: { ...valid.group, id: 'other' } } as never, request))
      .toBe(false)
  })
})

describe('遅い応答の照合', () => {
  const request = { accountId: 'account-1', groupId: 'group-1', generation: 3 }

  it('同じ対象でも前の読み込み世代は捨てる', () => {
    expect(sameDeleteImpactRequest(request, request)).toBe(true)
    expect(sameDeleteImpactRequest({ ...request, generation: 2 }, request)).toBe(false)
  })

  it('別アカウントと別メニューの応答を捨てる', () => {
    expect(sameDeleteImpactRequest({ ...request, accountId: 'account-2' }, request)).toBe(false)
    expect(sameDeleteImpactRequest({ ...request, groupId: 'group-2' }, request)).toBe(false)
    expect(sameDeleteImpactRequest(null, request)).toBe(false)
  })
})
