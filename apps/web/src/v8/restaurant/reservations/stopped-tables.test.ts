import { describe, expect, it } from 'vitest'
import { stoppedTablesText } from './format'

const table = (id: string, code: string, label: string) => ({ id, code, label })

describe('停止中の卓の知らせ', () => {
  it('卓番ではなく表示名で書き、数字だけの表示名も「卓」と分かる言葉にする', () => {
    // 卓番 7 の卓に、座席・卓管理で「2」という表示名を付けている店。
    expect(stoppedTablesText([table('t7', '7', '2')])).toBe('卓「2」は停止中のため出していません')
  })

  it('複数の卓は1つの文にまとめ、表示名をそのまま囲む', () => {
    const stopped = [table('t7', '7', '2'), table('q1', '9912091', 'QA-1209-codex-table-1'), table('q2', '9912092', 'QA-1209-codex-table-2')]
    expect(stoppedTablesText(stopped, stopped)).toBe('卓「2」「QA-1209-codex-table-1」「QA-1209-codex-table-2」は停止中のため出していません')
  })

  it('表示名が空の卓は卓番で書き、前後の空白は落とす', () => {
    expect(stoppedTablesText([table('t7', ' 7 ', '  ')])).toBe('卓「7」は停止中のため出していません')
    expect(stoppedTablesText([table('t8', '8', ' 窓際 ')])).toBe('卓「窓際」は停止中のため出していません')
  })

  it('同じ店のほかの卓と表示名が同じなら卓番を添え、卓番が表示名を含むときは卓番だけにして同じ言葉を重ねない', () => {
    const storeTables = [table('t1', 'T1', '2人卓'), table('t2', 'T2', '2人卓'), table('pa', '個室A', '個室'), table('pb', '個室B', '個室'), table('t7', '7', '2')]
    expect(stoppedTablesText([storeTables[1], storeTables[3], storeTables[4]], storeTables)).toBe('卓「T2・2人卓」「個室B」「2」は停止中のため出していません')
  })

  it('止めた卓どうしで表示名が同じときも、どの卓か見分けられる', () => {
    const stopped = [table('a', '7', '2'), table('b', '12', '2')]
    expect(stoppedTablesText(stopped)).toBe('卓「7・2」「12・2」は停止中のため出していません')
    // 数字だけの表示名は、卓番がその数字で始まっても卓番の一部と紛れるので添える。
    expect(stoppedTablesText([table('a', '21', '2'), table('b', '7', '2')])).toBe('卓「21・2」「7・2」は停止中のため出していません')
    // 卓番と表示名が同じ卓は、同じ言葉を2回書かない。
    expect(stoppedTablesText([table('a', '2', '2'), table('b', '7', '2')])).toBe('卓「2」「7・2」は停止中のため出していません')
  })

  it('表示名が空で卓番を表示名として使う稼働卓・停止卓と衝突するときも卓番を添えて見分ける', () => {
    // 稼働中の卓（label=''・code='2' → 実効表示名「2」）と、停止中の卓（code='7'・label='2'）が衝突する場合
    const withActiveFallback = [table('t2', '2', ''), table('t7', '7', '2')]
    expect(stoppedTablesText([withActiveFallback[1]], withActiveFallback)).toBe('卓「7・2」は停止中のため出していません')

    // 稼働中の卓（label=''・code='個室'）と停止中の卓（code='T5'・label='個室'、code='個室B'・label='個室'）が衝突する場合
    const nonNumericStore = [table('pa', '個室', '  '), table('t5', 'T5', '個室'), table('pb', '個室B', '個室')]
    expect(stoppedTablesText([nonNumericStore[1], nonNumericStore[2]], nonNumericStore)).toBe('卓「T5・個室」「個室B」は停止中のため出していません')

    // 停止中の卓どうしで、片方が label='' の卓番フォールバック（code='2'）でも同じ表記にならない
    expect(stoppedTablesText([table('t2', ' 2 ', '  '), table('t7', ' 7 ', ' 2 ')])).toBe('卓「2」「7・2」は停止中のため出していません')
    expect(stoppedTablesText([table('t7', '7', '2'), table('t2', '2', '')])).toBe('卓「7・2」「2」は停止中のため出していません')
  })

  it('表示名が付いた稼働卓でも、その卓番と同じ表示名の停止卓には卓番を添えて見分ける', () => {
    // 座席図では「2」、時間×卓では「2 テーブル2」と出る稼働卓（code='2'・label='テーブル2'）に対し、
    // 停止卓（code='7'・label='2'）が「卓「2」」とだけ出ると営業中の卓2が止まっているように見える（Claude C12）。
    const storeTables = [table('t2', '2', 'テーブル2'), table('t7', '7', '2')]
    expect(stoppedTablesText([storeTables[1]], storeTables)).toBe('卓「7・2」は停止中のため出していません')

    const alphaStore = [table('t2', 'T2', 'テーブル2'), table('t7', 'T7', 'T2')]
    expect(stoppedTablesText([alphaStore[1]], alphaStore)).toBe('卓「T7・T2」は停止中のため出していません')
  })
})
