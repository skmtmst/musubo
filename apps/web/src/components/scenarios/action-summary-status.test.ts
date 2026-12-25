/*
 * 処理の見出しは、シナリオの処理と自動応答の処理で同じ状態を同じ言い方で出す。
 * 8種類 × 6状態（選ばれていない・読み込み中・読めない・消えている・保管中・ある）を表で確かめる。
 */
import { describe, expect, it } from 'vitest'
import type { ScenarioAction } from '@line-crm/shared'
import { describeAction, type ActionLookupKind, type ActionLookups } from './action-editor'
import { actionRowTitle } from '@/components/shared/action-rows'
import type { ActionOptions } from '@/components/auto-replies/action-options'
import type { InlineAction } from '@/components/auto-replies/draft-fields'
import type { CandidateStatus } from '@/components/shared/action-target-heading'

type Kind = {
  type: string
  lookup: ActionLookupKind
  config: (id: string) => Record<string, unknown>
  scenario: { verb: string; noun: string; present: (quoted: string) => string }
  auto: { verb: string; noun: string }
}

const KINDS: Kind[] = [
  { type: 'tag', lookup: 'tags', config: (id) => ({ op: 'add', tagIds: id ? [id] : [] }),
    scenario: { verb: 'タグを追加', noun: 'タグ', present: (q) => `タグを追加${q}` }, auto: { verb: 'タグを付ける', noun: 'タグ' } },
  { type: 'friend_field', lookup: 'fields', config: (id) => ({ fieldId: id, op: 'set', value: 'x' }),
    scenario: { verb: '友だち情報を変える', noun: '項目', present: (q) => `${q}に「x」を入れる` }, auto: { verb: '友だち情報を変える', noun: '友だち情報欄' } },
  { type: 'support_mark', lookup: 'marks', config: (id) => ({ markId: id }),
    scenario: { verb: '対応マークを変更', noun: '対応マーク', present: (q) => `対応マークを${q}に変更` }, auto: { verb: '対応マークを付ける', noun: '対応マーク' } },
  { type: 'scenario', lookup: 'scenarios', config: (id) => ({ op: 'start', scenarioId: id }),
    scenario: { verb: 'シナリオの購読を始める', noun: 'シナリオ', present: (q) => `${q}の購読を始める` }, auto: { verb: 'シナリオを始める', noun: 'シナリオ' } },
  { type: 'common_var', lookup: 'vars', config: (id) => ({ varKey: id, op: 'add', value: '1' }),
    scenario: { verb: '共通情報を変える', noun: '共通情報', present: (q) => `${q}に「1」を足す` }, auto: { verb: '共通情報を変える', noun: '共通情報' } },
  { type: 'send_template', lookup: 'templates', config: (id) => ({ templateId: id }),
    scenario: { verb: 'テンプレートを送信', noun: 'テンプレート', present: (q) => `テンプレート${q}を送信` }, auto: { verb: 'テンプレートを送る', noun: 'テンプレート' } },
  { type: 'reminder', lookup: 'reminders', config: (id) => ({ reminderId: id }),
    scenario: { verb: 'リマインダ', noun: 'リマインダ', present: (q) => `リマインダ${q}` }, auto: { verb: 'リマインダを始める', noun: 'リマインダ' } },
  { type: 'event_booking', lookup: 'events', config: (id) => ({ eventId: id }),
    scenario: { verb: 'イベントに申し込む', noun: 'イベント', present: (q) => `イベントに申し込む${q}` }, auto: { verb: 'イベントに予約する', noun: 'イベント' } },
]

type State = 'unselected' | 'loading' | 'error' | 'gone' | 'archived' | 'present'
const STATES: State[] = ['unselected', 'loading', 'error', 'gone', 'archived', 'present']
const ID = 'x1'
const NAME = '春の案内'

/* 状態ごとの候補。保管中・ある以外は候補に対象が無い。 */
function candidates(state: State): { list: Array<{ id: string; name: string; status?: 'active' | 'archived' }>; status: CandidateStatus } {
  if (state === 'present') return { list: [{ id: ID, name: NAME, status: 'active' }], status: 'ready' }
  if (state === 'archived') return { list: [{ id: ID, name: NAME, status: 'archived' }], status: 'ready' }
  if (state === 'loading' || state === 'error') return { list: [], status: state }
  return { list: [], status: 'ready' }
}

function lookupsFor(kind: Kind, state: State): ActionLookups {
  const { list, status } = candidates(state)
  const base: ActionLookups = { tags: [], fields: [], marks: [], scenarios: [], vars: [], templates: [], reminders: [], events: [] }
  const filled = kind.lookup === 'vars' ? { vars: list.map((row) => ({ varKey: row.id, name: row.name, status: row.status })) } : { [kind.lookup]: list }
  return { ...base, ...filled, statuses: { [kind.lookup]: status } }
}

function optionsFor(kind: Kind, state: State): ActionOptions {
  const lookups = lookupsFor(kind, state)
  return { tags: lookups.tags, fields: lookups.fields, marks: lookups.marks, scenarios: lookups.scenarios, vars: lookups.vars,
    templates: lookups.templates, reminders: lookups.reminders, events: lookups.events, statuses: lookups.statuses }
}

function expected(verb: string, noun: string, state: State, present: (quoted: string) => string): string {
  switch (state) {
    case 'unselected': return `${verb}（${noun}未選択）`
    case 'loading': return `${verb}（${noun}の名前を読み込んでいます）`
    case 'error': return `${verb}（${noun}の名前を読み込めませんでした）`
    case 'gone': return `${verb}（選んだ${noun}が見つかりません）`
    case 'archived': return present(`「${NAME}（保管中）」`)
    case 'present': return present(`「${NAME}」`)
  }
}

const scenarioAction = (type: string, config: Record<string, unknown>) => ({ id: 'a', actionType: type, config } as unknown as ScenarioAction)
const inlineAction = (type: string, config: Record<string, unknown>) => ({ key: 'k', actionType: type, config, onFailure: 'continue' } as InlineAction)

describe('8種類×6状態の見出し', () => {
  for (const kind of KINDS) {
    for (const state of STATES) {
      const config = kind.config(state === 'unselected' ? '' : ID)
      it(`シナリオ ${kind.type} ${state}`, () => {
        expect(describeAction(scenarioAction(kind.type, config), lookupsFor(kind, state)))
          .toBe(expected(kind.scenario.verb, kind.scenario.noun, state, kind.scenario.present))
      })
      it(`自動応答 ${kind.type} ${state}`, () => {
        expect(actionRowTitle(inlineAction(kind.type, config), optionsFor(kind, state)))
          .toBe(expected(kind.auto.verb, kind.auto.noun, state, (quoted) => `${kind.auto.verb}${quoted}`))
      })
    }
  }
})

describe('状態の境目', () => {
  it('対応マークを外すのは markId が null の時だけ', () => {
    const lookups = lookupsFor(KINDS[2], 'present')
    expect(describeAction(scenarioAction('support_mark', { markId: null }), lookups)).toBe('マークを外す')
    expect(describeAction(scenarioAction('support_mark', { markId: '' }), lookups)).toBe('対応マークを変更（対応マーク未選択）')
    expect(describeAction(scenarioAction('support_mark', {}), lookups)).toBe('対応マークを変更（対応マーク未選択）')
    expect(actionRowTitle(inlineAction('support_mark', { markId: null }), optionsFor(KINDS[2], 'present'))).toBe('対応マークを外す')
    expect(actionRowTitle(inlineAction('support_mark', { markId: '' }), optionsFor(KINDS[2], 'present'))).toBe('対応マークを付ける（対応マーク未選択）')
  })

  it('対象を選ばずに購読を止めるのは、このシナリオを止める', () => {
    expect(describeAction(scenarioAction('scenario', { op: 'stop', scenarioId: '' }), lookupsFor(KINDS[3], 'present'))).toBe('このシナリオの購読を止める')
    expect(describeAction(scenarioAction('scenario', { op: 'stop', scenarioId: ID }), lookupsFor(KINDS[3], 'gone'))).toBe('シナリオの購読を止める（選んだシナリオが見つかりません）')
  })

  it('機能を使っていない種類は、消えたとは言わない', () => {
    const lookups: ActionLookups = { ...lookupsFor(KINDS[1], 'gone'), statuses: { fields: 'off' } }
    expect(describeAction(scenarioAction('friend_field', KINDS[1].config(ID)), lookups)).toBe('友だち情報を変える（項目の機能を使っていないため名前を出せません）')
    expect(actionRowTitle(inlineAction('friend_field', KINDS[1].config(ID)), { ...optionsFor(KINDS[1], 'gone'), statuses: { fields: 'off' } }))
      .toBe('友だち情報を変える（友だち情報欄の機能を使っていないため名前を出せません）')
  })

  it('ほかの種類が読めなくても、読めた種類は名前で言う', () => {
    const lookups: ActionLookups = { ...lookupsFor(KINDS[0], 'present'), statuses: { tags: 'ready', vars: 'off', events: 'error' } }
    expect(describeAction(scenarioAction('tag', KINDS[0].config(ID)), lookups)).toBe(`タグを追加「${NAME}」`)
  })

  it('複数のタグのうち1つが消えている時は、名前と見つからないタグを並べる', () => {
    const lookups = lookupsFor(KINDS[0], 'present')
    expect(describeAction(scenarioAction('tag', { op: 'add', tagIds: [ID, 'gone'] }), lookups)).toBe(`タグを追加「${NAME}・見つからないタグ」`)
  })
})
