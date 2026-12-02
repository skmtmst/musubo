import type { CommonVarChangeImpact } from '@line-crm/shared'
import { readFileSync } from 'node:fs'
import { readUiSource } from '../../../../scripts/test-ui-source.mjs'
import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import type { CommonVarDeleteImpact, CommonVarDeleteImpactItem } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import {
  CHANGE_PREVIEW_SOURCE,
  changeCounts,
  blockingErrors,
  changePreviewNotConnected,
  characterCountText,
  isChangeItem,
  reflectionScopeText,
  reflectionTimingText,
  reviewWarnings,
  changeSummaryText,
  hiddenText,
  historicalText,
  immediateItems,
  impactStateFromError,
  impactStateText,
  saveErrorText,
  scheduleErrorText,
} from './change-impact'

const EDIT = readUiSource(new URL('./edit/page.tsx', import.meta.url), 'utf8')

// 分割後も対象の処理だけを検査し、別の関数の同じ語で通さない。
function implementationBody(file: URL, name: string): string {
  const source = readFileSync(file, 'utf8')
  const tree = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const declaration = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  if (!declaration || !ts.isFunctionDeclaration(declaration) || !declaration.body) throw new Error(`${name} が見つかりません`)
  return declaration.body.getText(tree)
}
const SAVE_FN = implementationBody(new URL('../../../v8/common-vars-edit/edit-save.tsx', import.meta.url), 'saveCommonVar')

function usage(over: Partial<CommonVarDeleteImpactItem> = {}): CommonVarDeleteImpactItem {
  return {
    kind: 'template',
    kindLabel: 'テンプレート',
    name: '来店お礼',
    status: '使われています',
    href: '/templates/edit?id=t1',
    blocksDeletion: true,
    currentPreview: '営業時間は 10:00-19:00 です',
    ...over,
  }
}

function impact(over: Partial<CommonVarDeleteImpact> = {}): CommonVarDeleteImpact {
  return {
    variable: { id: 'cv-1', name: '営業時間', varKey: 'shop_hours' },
    total: 0,
    blockingTotal: 0,
    historicalTotal: 0,
    sendingFixedTotal: 0,
    unscopedFormTotal: 0,
    canDelete: true,
    byKind: {
      template: 0, broadcast: 0, scenario: 0, reminder: 0, auto_reply: 0,
      form: 0, automation: 0, friend_add: 0, common_action: 0,
    },
    items: [],
    unavailableReferences: [],
    checkedAt: '2026-09-02T12:00:00.000+09:00',
    recommendedAction: 'delete',
    ...over,
  }
}

describe('保存が落ちた理由を、運用者の言葉で出す', () => {
  it('権限が足りないときは「操作する権限がありません」と言う', () => {
    const text = saveErrorText(new ApiError(403, 'API error: 403'))
    expect(text).toContain('操作する権限がありません')
    expect(text).toContain('管理者')
  })

  it('対象が見つからないときは、開き直す先を言う', () => {
    const text = saveErrorText(new ApiError(404, 'API error: 404'))
    expect(text).toContain('見つかりませんでした')
    expect(text).toContain('LINEアカウント')
  })

  it('先に別の人が保存していたら、入力が残ることと上書きになることを言う（IDEA-14）', () => {
    // 「読み直してから」と言うと入力が消えると読める。画面は入力を残す。
    const text = saveErrorText(new ApiError(409, 'API error: 409'))
    expect(text).toContain('ほかの人が先に保存しました')
    expect(text).toContain('入力した内容は残っています')
  })

  it('確認のあとで使用先が変わった409は、確認を読み直したと言う', () => {
    const text = saveErrorText(new ApiError(409, 'API error: 409', 'impact_usage_changed'))
    expect(text).toContain('使用先が変わりました')
    expect(text).not.toContain('API error')
  })

  it('確認なしの保存を止められた428は、読み直したと言う', () => {
    expect(saveErrorText(new ApiError(428, 'API error: 428'))).toContain('影響の確認')
  })

  it('サーバー側の失敗は、待って試すことと連絡先を言う', () => {
    expect(saveErrorText(new ApiError(500, 'API error: 500'))).toContain('時間をおいて')
  })

  it('400はWorkerが書いた日本語をそのまま出す', () => {
    expect(saveErrorText(new ApiError(400, '名前を入力してください'))).toBe('名前を入力してください')
  })

  it('内部の英文（API error: NNN）を画面へ出さない', () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429, 500, 502, 503]) {
      expect(saveErrorText(new ApiError(status, `API error: ${status}`))).not.toContain('API error')
    }
  })

  it('通信そのものが落ちたときは、接続を確かめると言う', () => {
    expect(saveErrorText(new TypeError('Failed to fetch'))).toContain('接続を確かめて')
  })

  it('どの理由でも「保存に失敗しました」だけでは終わらせない', () => {
    const texts = [403, 404, 409, 500].map((s) => saveErrorText(new ApiError(s)))
    for (const text of texts) {
      expect(text).not.toBe('保存に失敗しました。通信を確かめて、もう一度お試しください。')
      expect(text.length).toBeGreaterThan(12)
    }
  })
})

describe('影響確認は、変わる場所と変わらない場所を分ける', () => {
  it('送信済みの分を「すぐ変わる」に混ぜない', () => {
    const counts = changeCounts(impact({ total: 5, blockingTotal: 2, historicalTotal: 3 }))
    expect(counts).toEqual({ immediate: 2, historical: 3, hidden: 0 })
  })

  it('保存すると何か所が変わるかを、差し込み名つきで言う', () => {
    const text = changeSummaryText(impact({ total: 15, blockingTotal: 15 }))
    expect(text).toContain('{{var.shop_hours}}')
    expect(text).toContain('15か所')
    expect(text).toContain('すぐ変わります')
  })

  it('0か所は「どこにも差し込まれていません」。未取得と混ぜない', () => {
    const text = changeSummaryText(impact())
    expect(text).toContain('どこにも差し込まれていません')
    expect(text).not.toContain('—')
  })

  it('送信済みは「変わりません」と必ず書く', () => {
    expect(historicalText(impact({ total: 4, blockingTotal: 1, historicalTotal: 3 })))
      .toContain('3か所は変わりません')
    expect(historicalText(impact())).toBeNull()
  })

  it('名前を出せない使用先も、件数と理由を隠さない', () => {
    const text = hiddenText(impact({
      unscopedFormTotal: 2,
      unavailableReferences: [{
        kind: 'form', kindLabel: '回答フォーム', count: 2,
        reason: '所属するLINEアカウントを確認できないため、名前と内容は表示しません',
      }],
    }))
    expect(text).toContain('回答フォーム2件')
    expect(text).toContain('所属するLINEアカウント')
  })

  it('一覧に出すのは、すぐ変わる使用先だけ', () => {
    const shown = immediateItems(impact({
      items: [usage({ name: '来店お礼' }), usage({ name: '送信済み配信', blocksDeletion: false })],
    }))
    expect(shown.map((i) => i.name)).toEqual(['来店お礼'])
  })
})

describe('反映範囲は状態ごとに分け、いつ効くかを保存前に書く（IDEA-14）', () => {
  it('変わる場所を、編集中・公開中・予約中などの状態別に数える', () => {
    const text = reflectionScopeText(impact({
      blockingTotal: 3,
      items: [
        usage({ name: '書いている途中の配信', status: '下書き' }),
        usage({ name: '公開中のルール', status: '公開中' }),
        usage({ name: '来週の配信', status: '配信予約中' }),
      ],
    }))
    expect(text).toBe('内訳: 下書き1件・公開中1件・配信予約中1件')
  })

  it('口が知らない呼び名も、落とさず末尾へ並べる', () => {
    const text = reflectionScopeText(impact({
      blockingTotal: 1,
      items: [usage({ status: '点検中' })],
    }))
    expect(text).toContain('点検中1件')
  })

  it('変わるものが無ければ内訳を出さない', () => {
    expect(reflectionScopeText(impact())).toBeNull()
  })

  it('予約中があるときは「予約したときの値で送る」と言う', () => {
    const text = reflectionTimingText(impact({
      blockingTotal: 1,
      items: [usage({ status: '配信予約中' })],
    }))
    expect(text).toContain('配信予約中の一斉配信は、予約したときの値で送られます。')
    expect(text).not.toContain('送信を始めるときの新しい値')
  })

  it('予約中が無ければ、次に送る・実行されるときからとだけ言う', () => {
    const text = reflectionTimingText(impact({
      blockingTotal: 1,
      items: [usage({ status: '下書き' })],
    }))
    expect(text).toContain('次に送る・実行されるときから')
    expect(text).not.toContain('配信予約中')
  })

  it('送信を始めた配信と送信済みは、変わらない側として数える', () => {
    const text = reflectionTimingText(impact({
      blockingTotal: 1,
      historicalTotal: 2,
      sendingFixedTotal: 3,
      items: [usage()],
    }))
    expect(text).toContain('送信を始めた配信3か所')
    expect(text).toContain('送信済み2か所')
    expect(text).toContain('変わりません')
  })

  it('変わるものも変わらないものも無ければ、何も書かない', () => {
    expect(reflectionTimingText(impact())).toBeNull()
  })
})

describe('取れないものは、取れないと書く', () => {
  /*
    2026-09-04: 変更後の文と文字数の検査は #773 でつながった。
    未接続の言い方は、**まだ他に取れないものが出たときのために残す。**
  */
  it('未接続の言い方は「まだ繋がっていません」＋取得元', () => {
    expect(changePreviewNotConnected())
      .toBe(`まだ繋がっていません。${CHANGE_PREVIEW_SOURCE}が接続されると表示されます。`)
  })

  it('403は「見る権限がありません」。読み込み失敗と分ける', () => {
    expect(impactStateFromError(new ApiError(403))).toBe('forbidden')
    expect(impactStateFromError(new ApiError(503))).toBe('error')
    expect(impactStateFromError(new TypeError('Failed to fetch'))).toBe('error')
  })

  it('状態ごとの言葉を混ぜない', () => {
    expect(impactStateText('loading')).toBe('読み込んでいます')
    expect(impactStateText('error')).toBe('読み込めませんでした')
    expect(impactStateText('forbidden')).toBe('見る権限がありません')
    expect(impactStateText('ready')).toBeNull()
  })
})

/*
 * 編集画面の動き（保存・予約の失敗の言葉・競合で入力を残す・影響確認の節の状態・
 * 作れない行と上限超えの出し方・型の検査）は `edit/page-behavior.test.tsx` が描いて押して守る。
 * 一覧の権限なし／通信障害の言い分けは `vars-load-failure-react.test.tsx`。
 * ここは一言で片付ける文・断言の文へ戻さない禁止の見張りだけを残す。
 */
describe('共通情報編集（V8）の画面を古い形へ戻さない', () => {
  it('保存・予約の失敗を一言の文や生の文言で片付けない', () => {
    expect(SAVE_FN).not.toContain("setError('保存に失敗しました。通信を確かめて、もう一度お試しください。')")
    expect(EDIT).not.toContain("e.message : '予約に失敗しました'")
  })

  it('古い「保存しました。」の出し方や、配信中にも反映と断言する文へ戻さない', () => {
    expect(EDIT).not.toContain('{saved &&')
    expect(EDIT).not.toContain('配信中の設定にも反映されます')
  })
})

describe('変更前確認（#773 の口）', () => {
  const item = (over: Partial<CommonVarChangeImpact['items'][number]> = {}) => ({
    kind: 'template' as const,
    kindLabel: 'テンプレート',
    name: '来店お礼',
    status: '配信中',
    href: '/templates/1',
    blocksDeletion: true,
    currentPreview: 'ありがとうございます',
    changesOnSave: true,
    previewAvailable: true,
    nextPreview: 'ありがとうございました',
    currentCharacterCount: 10,
    nextCharacterCount: 11,
    characterLimit: 5000,
    exceedsCharacterLimit: false,
    errors: [],
    warnings: [],
    ...over,
  })
  const impact = (items: ReturnType<typeof item>[]): CommonVarChangeImpact => ({
    variable: { id: 'cv-1', name: '店名', varKey: 'shop', currentValue: 'A', nextValue: 'B' },
    total: items.length,
    blockingTotal: items.filter((i) => i.changesOnSave).length,
    historicalTotal: 0,
    sendingFixedTotal: 0,
    unscopedFormTotal: 0,
    canDelete: false,
    byKind: {} as CommonVarChangeImpact['byKind'],
    items,
    unavailableReferences: [],
    checkedAt: '2026-09-04T00:00:00+09:00',
    errorTotal: items.reduce((s, i) => s + i.errors.length, 0),
    warningTotal: items.reduce((s, i) => s + i.warnings.length, 0),
    canSave: items.every((i) => i.errors.length === 0),
    recommendedAction: 'save',
  })

  it('止める理由は重ねず、1つずつ出す', () => {
    // 30か所が同じ理由で落ちるとき、30行並べても読めない。
    const same = '変更後の文が5,000文字を超えます'
    expect(blockingErrors(impact([
      item({ errors: [same] }),
      item({ errors: [same] }),
    ]))).toEqual([same])
  })

  it('確かめてほしいことは、止める理由と混ぜない', () => {
    const i = impact([item({ warnings: ['変更後の文は使用先を開いて確認してください'] })])
    expect(blockingErrors(i)).toEqual([])
    expect(reviewWarnings(i)).toEqual(['変更後の文は使用先を開いて確認してください'])
  })

  it('上限が無い使用先に「/ 5,000」と書かない', () => {
    // 無い決まりを作ってしまう。
    expect(characterCountText(item({ characterLimit: null, nextCharacterCount: 12 }))).toBe('12文字')
    expect(characterCountText(item({ characterLimit: 5000, nextCharacterCount: 12 }))).toBe('12 / 5,000文字')
  })

  it('文字数を数えられないときは 0 ではなく —', () => {
    // 0文字と「数えられない」は別のこと。0と書くと空になると読める。
    expect(characterCountText(item({ nextCharacterCount: null }))).toBe('—')
  })

  it('変更前確認の1件だけを見分ける', () => {
    expect(isChangeItem(item())).toBe(true)
    expect(isChangeItem({
      kind: 'template', kindLabel: 'テンプレート', name: '来店お礼',
      status: '配信中', href: '/templates/1', blocksDeletion: true, currentPreview: 'a',
    })).toBe(false)
  })
})

describe('予約の登録失敗（#578 L7）', () => {
  it('400の日本語はそのまま返す', () => {
    expect(scheduleErrorText(new ApiError(400, '過去の日時は指定できません')))
      .toBe('過去の日時は指定できません')
  })

  it('500の生文言は出さず予約用の定型文にする', () => {
    const text = scheduleErrorText(new ApiError(500, 'Internal server error'))
    expect(text).not.toContain('Internal server error')
    expect(text).toContain('予約を登録できませんでした')
  })

  it('403は権限の文にする', () => {
    expect(scheduleErrorText(new ApiError(403, 'API error: 403'))).toContain('管理者だけです')
  })

  it('通信失敗は予約用の文にする', () => {
    expect(scheduleErrorText(new TypeError('Failed to fetch'))).toContain('予約を登録できませんでした')
  })
})
