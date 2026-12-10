import { describe, expect, it } from 'vitest'
import { buildSteps, buildStepsFromApi, stepsForStyle, type StyleSetupProgress } from './steps'

const base = () => buildSteps({
  accounts: [], featureSet: null, tagCount: 0, friendFieldCount: 0, friendAdd: null,
  friendAddDraft: null, scenarios: [], role: 'owner' as const,
})

const restaurant = (steps: StyleSetupProgress['steps'] = {}) => stepsForStyle(base(), 'restaurant', { style: 'restaurant', steps })

/* 口の応答から作る。初期セットが済みのときは一覧から外れる。 */
const fromApi = (featureSet: 'done' | 'todo') => buildStepsFromApi([
  { key: 'accounts', state: 'done', href: '/accounts', reason: null },
  { key: 'featureSet', state: featureSet, href: '/settings', reason: null },
  { key: 'attributes', state: 'todo', href: '/tags?tab=tags', reason: null },
  { key: 'friendAdd', state: 'todo', href: '/friend-add-settings', reason: null },
  { key: 'scenario', state: 'todo', href: '/scenarios', reason: null },
  { key: 'firstMessage', state: 'todo', href: '/chats', reason: null },
])

describe('飲食の初期設定（承認済み Pen v09）', () => {
  it('初期セットが済みなら使う機能を外して9項目にする（②は事前確認）', () => {
    const result = stepsForStyle(fromApi('done'), 'restaurant', { style: 'restaurant', steps: {} })
    expect(result.map(step => step.key)).toEqual(['accounts', 'precheck', 'attributes', 'hours', 'friendAdd', 'scenario', 'followup', 'richMenu', 'firstMessage'])
    expect(result.map(step => step.title)).toEqual([
      'LINEアカウントをつなぐ', '事前確認', '卓と席を登録する', '営業時間を設定する',
      'コースとメニューを登録する', '予約枠と在庫を設定する', 'LINE来店フォローを確認する', 'リッチメニューを選ぶ', '最初の1通を受け取る',
    ])
    expect(result.map(step => step.ordinal)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9'])
  })

  it('営業時間の行き先：ふだんは Googleビジネス、手で入れる店は予約枠・在庫の「営業時間」（A04）', () => {
    const hoursOf = (progress: StyleSetupProgress) => stepsForStyle(fromApi('done'), 'restaurant', progress).find(step => step.key === 'hours')
    expect(hoursOf({ style: 'restaurant', steps: {} })?.action).toEqual({ label: '設定を開く', href: '/restaurant-test/google?tab=hours' })
    const manual = hoursOf({ style: 'restaurant', hoursManual: true, steps: { hours: { complete: false, reason: '予約を受け付ける曜日と時間を設定してください' } } })
    expect(manual?.action).toEqual({ label: '営業時間を開く', href: '/restaurant-test/inventory#rs-hours-title' })
    expect(manual?.condition).toBe('予約を受ける曜日と時間が設定されている')
    expect(manual?.state).toBe('todo')
  })

  it('初期セットがまだなら一覧に残して10項目にする', () => {
    const result = stepsForStyle(fromApi('todo'), 'restaurant', { style: 'restaurant', steps: {} })
    expect(result.map(step => step.key)).toEqual(['accounts', 'featureSet', 'precheck', 'attributes', 'hours', 'friendAdd', 'scenario', 'followup', 'richMenu', 'firstMessage'])
    expect(result.map(step => step.ordinal)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
  })

  it('リッチメニューを選ぶは最後の手順の直前に置く（メニューや予約枠を決めた後に選ぶ）', () => {
    const result = restaurant()
    expect(result.map(step => step.key)).toEqual(['accounts', 'featureSet', 'precheck', 'attributes', 'hours', 'friendAdd', 'scenario', 'followup', 'richMenu', 'firstMessage'])
    expect(result.map(step => step.ordinal)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
    const step = result[8]
    expect(step.title).toBe('リッチメニューを選ぶ')
    expect(step.action).toEqual({ label: 'リッチメニューを選ぶ', href: '/?guide=richMenu' })
    expect(step.condition).toContain('下書き')
  })

  it('下書きが1つでもあれば済み、無ければまだ、読めなければ未確認にする', () => {
    expect(restaurant({ richMenu: { complete: true } })[8].state).toBe('done')
    const todo = restaurant({ richMenu: { complete: false, reason: '最初のリッチメニューを選び、下書きを作ってください' } })[8]
    expect(todo.state).toBe('todo')
    expect(todo.next).toContain('下書き')
    const unknown = restaurant({ richMenu: { complete: null, reason: 'リッチメニューの状態を確認できませんでした' } })[8]
    expect(unknown.state).toBe('unknown')
    expect(unknown.next).toBe('リッチメニューの状態を確認できませんでした')
  })

  it('事前確認は4つ答えていれば済み、まだなら「答える」へ、読めなければ未確認にする', () => {
    const at = (steps: Parameters<typeof restaurant>[0]) => restaurant(steps).find(item => item.key === 'precheck')!
    expect(at({}).title).toBe('事前確認')
    expect(at({}).action).toEqual({ label: '事前確認に答える', href: '/?guide=precheck' })
    expect(at({ precheck: { complete: true } }).state).toBe('done')
    const todo = at({ precheck: { complete: false, reason: '使うものを4つ答えてください' } })
    expect(todo.state).toBe('todo')
    expect(todo.next).toBe('使うものを4つ答えてください')
    expect(at({ precheck: { complete: null, reason: '事前確認の答えを確認できませんでした' } }).state).toBe('unknown')
  })

  it('権限が無い人には操作させず、済みにもしない', () => {
    const steps = base().map(step => step.key === 'attributes' ? { ...step, state: 'forbidden' as const } : step)
    const step = stepsForStyle(steps, 'restaurant', { style: 'restaurant', steps: { richMenu: { complete: true } } }).find(item => item.key === 'richMenu')
    expect(step).toMatchObject({ state: 'forbidden', action: null, blockedReason: '管理者に頼んでください' })
  })
})

describe('事前確認の行（A01）', () => {
  it('はじめにやることの行は「答える →」で事前確認の窓を開く', async () => {
    const { summarizeFirstSteps } = await import('@/v8/dashboard/first-steps-model')
    const row = summarizeFirstSteps(fromApi('done'), 'restaurant', { style: 'restaurant', steps: { precheck: { complete: false } } }).steps.find(step => step.key === 'precheck')!
    expect(row).toMatchObject({ ordinal: '2', label: '事前確認', href: '/?guide=precheck', link: '答える →', done: false })
  })

  it('飲食店以外のスタイルには事前確認を出さない', () => {
    for (const style of ['standard', 'salon', 'consult', 'lesson', 'ec'] as const) {
      expect(stepsForStyle(fromApi('done'), style, { style, steps: {} }).some(step => step.key === 'precheck')).toBe(false)
    }
  })
})
