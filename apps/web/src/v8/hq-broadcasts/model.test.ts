/*
 * 統括の一括配信（提案 E-9）の計算の試験。差し込みの置き換え・確かめの札・送る店と外す店の数・表のまとめ方・結果の札。
 */
import { describe, expect, it } from 'vitest'
import type { HqBroadcastPreflight, HqBroadcastRun } from '@line-crm/shared'
import { blockedReasonLines, canRetry, failedCount, failureLines, fromApiContent, preflightStatusView, previewText, resultStatusView, runStatusView, runTitle, scheduledIso, sendTotals, splitPreflightRows, toApiContent, unknownCount } from './model'

const check = (id: string, people: number, remaining: number | null, reasons: string[] = [], excluded = false): HqBroadcastPreflight => ({
  accountId: id, accountName: id, audienceCount: people, remaining, connected: true, paused: reasons.some((r) => r.includes('停止')), blockedReasons: reasons, excluded, broadcastId: null,
})
type Target = HqBroadcastRun['targets'][number]
const target = (c: HqBroadcastPreflight, status: string, total: number, success: number, extra: Partial<Target> = {}): Target => ({
  ...c, status, totalCount: total, successCount: success, version: 1, retryableCount: 0, stopped: false, ...extra,
})

describe('一括配信の計算', () => {
  it('画面の差し込みを口の書き方に置き換える（店名・電話・予約ページ・友だちの名前）', () => {
    expect(toApiContent('{店名}より：{友だちの名前}さん {店の電話番号} → {予約ページ}'))
      .toBe('{{account.name}}より：{{name}}さん {{var.store_phone}} → {{var.reservation_url}}')
  })

  it('見え方の例は店の名前を入れ、予約ページの矢印ごと省く', () => {
    expect(previewText('{店名}より：ご予約は LINE から → {予約ページ}', '銀座店')).toBe('銀座店より：ご予約は LINE から')
  })

  it('配信タイトルは本文の1行目から作る（差し込みは除く・40字まで）', () => {
    expect(runTitle('{店名}より：1月の限定メニュー\n2行目')).toBe('より：1月の限定メニュー')
    expect(runTitle('')).toBe('統括の一括配信')
    expect(runTitle('あ'.repeat(50))).toHaveLength(40)
  })

  it('確かめの札：足りる・足りない通数・接続切れ・止めている', () => {
    expect(preflightStatusView(check('a', 10, 20)).label).toBe('足りる')
    expect(preflightStatusView(check('b', 5880, 2100, ['今月の送信枠が足りません'])).label).toBe('3,780 通 足りない')
    expect(preflightStatusView(check('c', 1, 1, ['LINEに接続されていません'])).label).toBe('LINE の接続切れ')
    expect(preflightStatusView(check('d', 1, 1, ['店舗または配信が停止中'])).label).toBe('配信を止めている')
  })

  it('下書きを読み直すとき、口の書き方を画面の差し込みに戻す（空白入りも）', () => {
    expect(fromApiContent('{{ account.name }}より：{{name}}さん {{var.store_phone}} → {{var.reservation_url}}'))
      .toBe('{店名}より：{友だちの名前}さん {店の電話番号} → {予約ページ}')
  })

  it('店の共通情報が足りない店：本文で使っている電話番号・予約ページを札に書く', () => {
    const blocked = check('e', 1, 10, ['店舗の共通情報を確認してください'])
    expect(preflightStatusView(blocked, '{店名}：{店の電話番号} → {予約ページ}').label).toBe('店の電話番号・予約ページが未設定')
    expect(preflightStatusView(blocked, '{店名}より').label).toBe('共通情報が足りない')
    expect(preflightStatusView(check('f', 0, 10, ['友だちが0人です'])).label).toBe('友だちが0人')
  })

  it('失敗の理由は除外対象を除き、人数とやり直せるかを添える', () => {
    const lines = failureLines({ targets: [
      target(check('銀座店', 10, 10), 'sent', 0, 0, { failureReasons: [{ code: 'no_friends', label: '友だちが0人です', count: 0, retryable: false }] }),
      target(check('梅田店', 10, 10, [], true), 'excluded', 0, 0, { failureReasons: [{ code: 'x', label: '出さない', count: 1, retryable: false }] }),
      target(check('名古屋店', 10, 10), 'failed', 3, 0, { failureReasons: [{ code: 'line_busy', label: 'LINEが混雑しています', count: 3, retryable: true }] }),
    ] })
    expect(lines.map((l) => `${l.store}:${l.text}`)).toEqual(['銀座店:友だちが0人です', '名古屋店:LINEが混雑しています（3 人）・やり直せます'])
  })

  it('送る店と除外する店の数と人数（除外済み・問題のある店は除外側）', () => {
    const totals = sendTotals([check('a', 100, 500), check('b', 50, 10, ['今月の送信枠が足りません']), check('c', 30, 500, [], true)])
    expect(totals).toEqual({ sendStores: 1, sendPeople: 100, skipStores: 2, skipPeople: 80 })
  })

  it('表：外す店は必ず1行ずつ、送る店は合わせて4行まで。残りは「ほか N店」（1店だけならまとめない）', () => {
    const list = [check('ok1', 1, 9), check('ng1', 1, 0, ['今月の送信枠が足りません']), check('ng2', 1, 9, ['LINEに接続されていません']), check('ng3', 1, 9, ['店舗または配信が停止中']), check('ok2', 1, 9), check('ok3', 1, 9)]
    const { shown, rest } = splitPreflightRows(list, 4)
    expect(shown.map((p) => p.accountId)).toEqual(['ok1', 'ng1', 'ng2', 'ng3'])
    expect(rest.map((p) => p.accountId)).toEqual(['ok2', 'ok3'])
    expect(splitPreflightRows(list.slice(0, 5), 4).rest).toEqual([])
  })

  it('結果の札：送れた・失敗・除外理由・取消済み', () => {
    expect(resultStatusView(target(check('a', 10, 9), 'sent', 10, 8)).label).toBe('送れた')
    expect(resultStatusView(target(check('b', 10, 9), 'failed', 10, 0)).label).toBe('失敗')
    expect(resultStatusView(target(check('c', 10, 1, ['今月の送信枠が足りません'], true), 'excluded', 0, 0)).label).toBe('外した')
    expect(resultStatusView(target(check('d', 10, 9), 'cancelled', 0, 0)).label).toBe('取り消した')
  })

  it('追加処理の理由は、ボタンの名前に「停止」「タグ」が入っていても別の理由の札にしない', () => {
    const personal = '吹き出し1の「停止中のタグ」のリンク（名前）は、人によって変わる値が入ったまま押されたときの追加処理が付いているため、送れません。'
    const tracking = '吹き出し1の「予約する」は、クリックの計測がオフのまま押されたときの追加処理が付いているため、送れません。計測をオンにするか、追加処理を外してください。'
    expect(preflightStatusView({ ...check('a', 1, 10, [personal]), paused: false }).label).toBe('追加処理が使えない')
    expect(preflightStatusView(check('b', 1, 10, [tracking])).label).toBe('リンクの計測がオフ')
  })

  it('止めた理由は全文のまま並べ、同じ理由の店は1行にまとめる', () => {
    const list = [check('銀座店', 1, 1, ['理由その1', '理由その2']), check('新宿店', 1, 1, ['理由その1']), check('横浜店', 1, 1), check('梅田店', 1, 1, ['理由その1'])]
    expect(blockedReasonLines(list, '店').map(({ subject, subjectFull, text }) => [subject, subjectFull, text])).toEqual([
      ['銀座店 ほか 2店', '銀座店・新宿店・梅田店', '理由その1'],
      ['銀座店', '銀座店', '理由その2'],
    ])
    expect(blockedReasonLines([check('横浜店', 1, 1)], '店')).toEqual([])
  })

  it('やり直せるのは一時的な失敗が残る店か失敗した店だけ。取消済み配信・除外済み店舗はやり直せない', () => {
    const failed = target(check('a', 10, 9), 'failed', 10, 0, { broadcastId: 'b-1' })
    const sent = target(check('b', 10, 9), 'sent', 10, 10, { broadcastId: 'b-2' })
    expect(canRetry({ status: 'scheduled' }, failed)).toBe(true)
    expect(canRetry({ status: 'scheduled' }, sent)).toBe(false)
    expect(canRetry({ status: 'scheduled' }, { ...sent, retryableCount: 3 })).toBe(true)
    expect(canRetry({ status: 'cancelled' }, failed)).toBe(false)
  })

  it('予約の日時は日付と時刻から作る。形が違えば null', () => {
    expect(scheduledIso('2027-01-15', '11:00')).toBe('2027-01-15T02:00:00.000Z')
    expect(scheduledIso('2027/01/15', '11:00')).toBeNull()
  })

  it('結果不明がある店舗と配信は失敗や送信済みにせず「確認が必要」にし、失敗数から分ける', () => {
    const t = target(check('a', 10, 9), 'needs_confirmation', 3, 0, {
      broadcastId: 'b-unknown',
      unknownCount: 3,
      failureReasons: [{ code: 'delivery_unknown', label: 'LINEの応答なし（届いたか確認が必要）', count: 3, retryable: false }],
    })
    expect(unknownCount(t)).toBe(3)
    expect(failedCount(t)).toBe(0)
    expect(resultStatusView(t)).toEqual({ label: '確認が必要', tone: 'warning' })
    expect(runStatusView({ status: 'scheduled', targets: [t] })).toEqual({ label: '確認が必要', tone: 'warning' })
    expect(canRetry({ status: 'scheduled' }, t)).toBe(false)
    expect(canRetry({ status: 'scheduled' }, { ...t, retryableCount: 1 })).toBe(true)
  })
})
