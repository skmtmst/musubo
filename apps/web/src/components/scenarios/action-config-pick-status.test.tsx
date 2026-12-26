// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const slots = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<Record<string, unknown>>()
  return { ...actual, eventsApi: { ...(actual.eventsApi as object), listSlots: slots.list } }
})

import { ActionConfigEditor } from './action-editor'

afterEach(cleanup)

type State = 'loading' | 'error' | 'ready'
/* 種類ごとの候補の状態。'error' は、その種類の候補が届いていれば別の種類だけが読めなかった時として渡す。 */
const KINDS = ['tags', 'fields', 'marks', 'scenarios', 'vars', 'templates', 'reminders', 'events'] as const
const LOOKUP: Record<string, (typeof KINDS)[number]> = { support_mark: 'marks', common_var: 'vars', scenario: 'scenarios', friend_field: 'fields', send_template: 'templates', reminder: 'reminders', event_booking: 'events' }
const flags = (state: State, actionType: string, extra: Record<string, unknown>) => {
  if (state !== 'error') return { statuses: Object.fromEntries(KINDS.map((kind) => [kind, state])) }
  const kind = LOOKUP[actionType]
  const loaded = Array.isArray(extra[kind]) && (extra[kind] as unknown[]).length > 0
  return { statuses: Object.fromEntries(KINDS.map((other) => [other, other === kind ? (loaded ? 'ready' : 'error') : 'error'])) }
}
function show(actionType: string, config: Record<string, unknown>, state: State, extra: Record<string, unknown> = {}) {
  const props = { action: { id: 'a1', scenarioId: 's1', hook: 'step_sent', stepId: null, choiceIndex: null, sortOrder: 0, actionType, config, condition: null, repeatOnRefire: true }, accountId: 'acc-1', tags: [], fields: [], marks: [], scenarios: [], vars: [], templates: [], reminders: [], events: [], onChange: () => {}, ...flags(state, actionType, extra), ...extra }
  render(<ActionConfigEditor {...(props as never)} />)
}
const fields = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')]
const field = (index = 0) => fields()[index]!
const invalid = (el: HTMLElement) => el.querySelector('[aria-invalid="true"]') !== null

const cases: { name: string; type: string; config: Record<string, unknown>; noun: string; found: Record<string, unknown> }[] = [
  { name: '対応マーク', type: 'support_mark', config: { markId: 'mk-1' }, noun: '対応マーク', found: { marks: [{ id: 'mk-1', name: '要電話' }] } },
  { name: '共通情報', type: 'common_var', config: { varKey: 'cv-1', op: 'add' }, noun: '共通情報', found: { vars: [{ varKey: 'cv-1', name: '来店回数' }] } },
  { name: '対象のシナリオ', type: 'scenario', config: { op: 'start', scenarioId: 'sc-1' }, noun: 'シナリオ', found: { scenarios: [{ id: 'sc-1', name: '秋のフォロー' }] } },
  { name: '友だち情報の項目', type: 'friend_field', config: { fieldId: 'ff-1', op: 'set' }, noun: '友だち情報欄', found: { fields: [{ id: 'ff-1', name: '誕生日' }] } },
  { name: 'テンプレート', type: 'send_template', config: { templateId: 'tp-1' }, noun: 'テンプレート', found: { templates: [{ id: 'tp-1', name: '来店お礼' }] } },
  { name: 'リマインダ', type: 'reminder', config: { reminderId: 'rm-1' }, noun: 'リマインダ', found: { reminders: [{ id: 'rm-1', name: '前日のお知らせ' }] } },
  { name: 'イベント予約', type: 'event_booking', config: { op: 'register', eventId: 'ev-1' }, noun: 'イベント', found: { events: [{ id: 'ev-1', name: '料理教室' }] } },
]

describe('シナリオのアクションの選ぶ欄は、候補の読み込みの状態を分けて出す', () => {
  slots.list.mockReturnValue(new Promise(() => {}))
  for (const c of cases) {
    it(`${c.name}：読み込み中は赤くせず読み込み中と出す`, () => {
      show(c.type, c.config, 'loading')
      expect(field().textContent).toContain('読み込み中')
      expect(invalid(field())).toBe(false)
    })
    it(`${c.name}：読み込めなかった時はそう出し、候補に無いとは言わない`, () => {
      show(c.type, c.config, 'error')
      expect(field().textContent).toContain(`${c.noun}を読み込めませんでした`)
      expect(invalid(field())).toBe(false)
      expect(document.body.textContent).not.toContain('候補にありません')
      expect(document.body.textContent).not.toMatch(/選べる.+がありません/)
    })
    it(`${c.name}：読み込んだ候補に無い時は選び直しを求める`, () => {
      show(c.type, c.config, 'ready')
      expect(field().textContent).toContain(`${c.noun}は今は選べません`)
      expect(invalid(field())).toBe(true)
    })
    it(`${c.name}：一部の候補を読み込めなくても、見つかった名前はそのまま出す`, () => {
      show(c.type, c.config, 'error', c.found)
      expect(field().textContent).not.toContain('読み込めませんでした')
      expect(invalid(field())).toBe(false)
    })
  }
  it('開催回：読み込めなかった時はそう出し、選んだ回は残す', async () => {
    slots.list.mockRejectedValueOnce(new Error('network'))
    const changed = vi.fn()
    show('event_booking', { op: 'register', eventId: 'ev-1', slotId: 'sl-1' }, 'ready', { events: [{ id: 'ev-1', name: '料理教室' }], onChange: changed })
    await waitFor(() => expect(field(1).textContent).toContain('開催回を読み込めませんでした'))
    expect(invalid(field(1))).toBe(false)
    expect(changed).not.toHaveBeenCalled()
  })
  it('開催回：読み込み中は赤くせず読み込み中と出す', () => {
    slots.list.mockReturnValueOnce(new Promise(() => {}))
    show('event_booking', { op: 'register', eventId: 'ev-1', slotId: 'sl-1' }, 'ready', { events: [{ id: 'ev-1', name: '料理教室' }] })
    expect(field(1).textContent).toContain('読み込み中')
    expect(invalid(field(1))).toBe(false)
  })
})

const others: Record<string, Record<string, unknown>> = {
  scenario: { scenarios: [{ id: 'sc-9', name: '冬のフォロー' }] },
  send_template: { templates: [{ id: 'tp-9', name: '冬のお知らせ' }] },
  reminder: { reminders: [{ id: 'rm-9', name: '当日のお知らせ' }] },
  event_booking: { events: [{ id: 'ev-9', name: '写真教室' }] },
  support_mark: { marks: [{ id: 'mk-9', name: '要折り返し' }] },
  common_var: { vars: [{ varKey: 'cv-9', name: '紹介数' }] },
  friend_field: { fields: [{ id: 'ff-9', name: '血液型' }] },
}
const otherName = (type: string) => Object.values(others[type])[0] as { name: string }[]

describe('ほかの種類の候補だけ読み込めなかった時も、読めた候補は選べる', () => {
  for (const c of cases) {
    const blank = Object.fromEntries(Object.entries(c.config).map(([key, value]) => [key, key === 'op' ? value : '']))
    it(`${c.name}：未選択から開くと、読めた候補が並び選べる`, async () => {
      show(c.type, blank, 'error', others[c.type])
      const button = field().querySelector('button')!
      fireEvent.click(button)
      const dialog = await screen.findByRole('dialog', { hidden: true })
      expect(dialog.textContent).toContain(otherName(c.type)[0].name)
      expect(dialog.textContent).not.toContain('読み込めませんでした')
    })
    it(`${c.name}：選んであった物が読めた候補に無い時は、選び直しを求める`, () => {
      show(c.type, c.config, 'error', others[c.type])
      expect(field().textContent).toContain(`${c.noun}は今は選べません`)
      expect(invalid(field())).toBe(true)
    })
  }
})
