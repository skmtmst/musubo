import { describe, expect, it } from 'vitest'
import {
  blockedReason,
  canDelete,
  checkedAtText,
  consequenceText,
  NOT_AVAILABLE,
  placeholderText,
  splitItems,
  unavailableText,
  usageText,
} from './delete-impact'

const impact = (over: Record<string, unknown> = {}) =>
  ({
    variable: { id: 'v1', name: '営業時間', varKey: 'shop_hours' },
    total: 3, blockingTotal: 2, historicalTotal: 1, unscopedFormTotal: 1,
    canDelete: false, byKind: {}, items: [], unavailableReferences: [],
    checkedAt: '2026-08-31T01:00:00.000Z', recommendedAction: 'review_references',
    ...over,
  }) as never

describe('差し込みキー', () => {
  it('実際に置き換えられる {{var.<varKey>}} の形で出す', () => {
    /*
     * `{営業時間}` は置き換え対象にならず、そのまま相手へ届く。
     * 案内する表記は挿入ツールが入れる形と同じにする（VAR-01）。
     */
    expect(placeholderText('shop_hours')).toBe('{{var.shop_hours}}')
  })
})

describe('使われている数', () => {
  it('0か所を未取得と混ぜない', () => {
    expect(usageText(impact({ total: 0 }))).toBe('どこにも差し込まれていません。')
  })

  it('件数と差し込みキーを一緒に出す', () => {
    expect(usageText(impact())).toContain('{{var.shop_hours}} は 3か所で差し込まれています')
  })
})

describe('消したときに起きること', () => {
  it('「消えます」ではなく「空欄のまま送られます」と言う', () => {
    /*
     * 差し込みが消えても文そのものは送られ続ける。
     * 「消えます」だと、その文ごと止まると読める。
     */
    const text = consequenceText(impact())
    expect(text).toContain('空欄のまま送られます')
    expect(text).not.toContain('消えます')
  })

  it('どこにも使われていなければ何も言わない', () => {
    expect(consequenceText(impact({ total: 0 }))).toBeNull()
  })
})

describe('使用先の分け方', () => {
  it('送信済みを消せない理由に混ぜない', () => {
    /*
     * もう送ったものは、これから変わることが無い。
     * 同じ一覧に混ぜると「なぜ消せないのか」が読めなくなる。
     */
    const { blocking, historical } = splitItems([
      { blocksDeletion: true, name: 'A' } as never,
      { blocksDeletion: false, name: 'B' } as never,
    ])
    expect(blocking.map((i) => i.name)).toEqual(['A'])
    expect(historical.map((i) => i.name)).toEqual(['B'])
  })
})

describe('見せられない使用先', () => {
  it('件数を隠さず、名前だけ出せないと言う', () => {
    const text = unavailableText(impact({
      unavailableReferences: [{ kind: 'form', kindLabel: '回答フォーム', count: 1, reason: '所属を確認できないため' }],
    }))
    expect(text).toContain('回答フォーム1件')
    expect(text).toContain('所属を確認できないため')
  })

  it('無ければ何も言わない', () => {
    expect(unavailableText(impact())).toBeNull()
  })
})

describe('消してよいか', () => {
  it('差し込みキーを打つまで押せない', () => {
    /*
     * 空欄のまま送られる場所がある操作を、ボタン1つで通さない。
     * 取り消せないので、対象を取り違えたまま押せる形にしない。
     */
    const ok = impact({ canDelete: true, total: 0, blockingTotal: 0 })
    // Q: キーと消した理由の両方がそろって初めて押せる。
    expect(canDelete({ impact: ok, typedKey: '{{var.shop_hours}}', reason: '', busy: false })).toBe(false)
    expect(canDelete({ impact: ok, typedKey: '', reason: '整理', busy: false })).toBe(false)
    expect(canDelete({ impact: ok, typedKey: '{{var.shop_hours}}', reason: '整理', busy: false })).toBe(true)
    expect(canDelete({ impact: ok, typedKey: ' {{var.shop_hours}} ', reason: '整理', busy: false })).toBe(true)
    expect(canDelete({ impact: ok, typedKey: '{営業時間}', reason: '整理', busy: false })).toBe(false)
  })

  it('使われているあいだは、キーを打っても押せない', () => {
    expect(canDelete({ impact: impact(), typedKey: '{{var.shop_hours}}', reason: '整理', busy: false })).toBe(false)
  })

  it('読み込めていないときと送信中は押せない', () => {
    expect(canDelete({ impact: null, typedKey: '{{var.shop_hours}}', reason: '整理', busy: false })).toBe(false)
    expect(canDelete({ impact: impact({ canDelete: true }), typedKey: '{{var.shop_hours}}', reason: '整理', busy: true })).toBe(false)
  })
})

describe('押せない理由', () => {
  it('使われている数を言う', () => {
    expect(blockedReason({ impact: impact(), typedKey: '', reason: '' })).toContain('2か所で使われているあいだは')
  })

  it('理由が未入力なら、そのことを言う', () => {
    expect(blockedReason({ impact: impact({ canDelete: true }), typedKey: '{{var.shop_hours}}', reason: '' }))
      .toContain('削除した理由を入力してください')
  })

  it('キーが未入力なら、そのことを言う', () => {
    expect(blockedReason({ impact: impact({ canDelete: true }), typedKey: '', reason: '整理' }))
      .toContain('{{var.shop_hours}} を入力してください')
  })

  it('押せるときは理由を出さない', () => {
    expect(blockedReason({ impact: impact({ canDelete: true }), typedKey: '{{var.shop_hours}}', reason: '整理' })).toBeNull()
  })

  it('打ってもらうキーは本文で効く表記と同じにする', () => {
    /*
     * 運用者が写すのは画面の案内。`{営業時間}` を打たせても
     * 本文では置き換えられないので、実際の差し込み形を出す。
     */
    expect(blockedReason({ impact: impact({ canDelete: true }), typedKey: '', reason: '整理' }))
      .toContain(placeholderText('shop_hours'))
  })
})

describe('確かめた時刻', () => {
  it('読めなければ「—（未取得）」', () => {
    expect(checkedAtText('こわれた日付')).toBe(NOT_AVAILABLE)
  })
})
