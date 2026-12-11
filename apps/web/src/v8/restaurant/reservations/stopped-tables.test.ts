import { describe, expect, it } from 'vitest'
import { stoppedTablesText } from './format'

describe('停止中の卓の知らせ', () => {
  it('数字だけの卓番も「卓」と分かる言葉にする', () => {
    expect(stoppedTablesText([{ code: '7' }])).toBe('卓「7」は停止中のため出していません')
  })

  it('複数の卓は1つの文にまとめ、数字以外の卓番もそのまま囲む', () => {
    expect(stoppedTablesText([{ code: '7' }, { code: '個室B' }])).toBe('卓「7」「個室B」は停止中のため出していません')
  })
})
