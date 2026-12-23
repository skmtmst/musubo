/*
 * 動作の見出しは、候補を読み込み中・読めなかった時に、選んだ対象を「未選択」「名称不明」や
 * 別の意味（マークを外す）に言い換えず、名前を読み込んでいる・読めなかったと言う。
 */
import { describe, expect, it } from 'vitest'
import { describeAction, type ActionLookups } from './action-editor'
import type { ScenarioAction } from '@line-crm/shared'

const empty: ActionLookups = { tags: [], fields: [], marks: [], scenarios: [], vars: [], templates: [], reminders: [], events: [] }
const act = (actionType: string, config: Record<string, unknown>) => ({ id: 'a', actionType, config } as unknown as ScenarioAction)
const cases: Array<[string, ScenarioAction, string]> = [
  ['タグ', act('tag', { op: 'add', tagIds: ['t1'] }), 'タグを追加（タグの名前を'],
  ['項目', act('friend_field', { fieldId: 'f1', op: 'set', value: 'x' }), '友だち情報を変える（項目の名前を'],
  ['対応マーク', act('support_mark', { markId: 'm1' }), '対応マークを変える（対応マークの名前を'],
  ['シナリオ', act('scenario', { op: 'start', scenarioId: 's1' }), 'シナリオの購読を始める（シナリオの名前を'],
  ['共通情報', act('common_var', { varKey: 'v1', value: 1 }), '共通情報を変える（共通情報の名前を'],
  ['テンプレート', act('send_template', { templateId: 'tp1' }), 'テンプレートを送信（テンプレートの名前を'],
  ['リマインダ', act('reminder', { reminderId: 'r1' }), 'リマインダ（リマインダの名前を'],
  ['イベント', act('event_booking', { eventId: 'e1' }), 'イベントに申し込む（イベントの名前を'],
]

describe('候補を読み込み中・読めなかった時の見出し', () => {
  for (const [noun, action, head] of cases) {
    it(`${noun}: 読み込み中は読み込んでいると言う`, () => {
      expect(describeAction(action, { ...empty, status: 'loading' })).toBe(`${head}読み込んでいます）`)
    })
    it(`${noun}: 読めなかった時は読めなかったと言う`, () => {
      expect(describeAction(action, { ...empty, status: 'error' })).toBe(`${head}読み込めませんでした）`)
    })
    it(`${noun}: 読み終えて無い時は読み込みの話をしない`, () => {
      expect(describeAction(action, { ...empty, status: 'ready' })).not.toContain('名前を読み込')
    })
  }
})
