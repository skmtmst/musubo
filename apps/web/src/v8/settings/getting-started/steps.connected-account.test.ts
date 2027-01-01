import { ACCOUNT_STYLES } from '@line-crm/shared'
import { describe, expect, it } from 'vitest'
import { summarizeFirstSteps } from '@/v8/dashboard/first-steps-model'
import { buildStepsFromApi, doneCount, stepsForStyle } from './steps'

type State = 'done' | 'stalled' | 'todo' | 'unknown' | 'forbidden'
const load = (accounts: State, rest: State = 'todo') => buildStepsFromApi((['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'] as const).map(key => ({
  key, state: key === 'accounts' ? accounts : key === 'featureSet' ? 'done' : rest, href: '/x', reason: null,
})) as Parameters<typeof buildStepsFromApi>[0])

describe.each([...ACCOUNT_STYLES, null])('スタイル %s の「LINEアカウントをつなぐ」', style => {
  it('つながっていれば並びから外し、番号と件数を残りだけで数える', () => {
    const shown = stepsForStyle(load('todo'), style)
    const steps = stepsForStyle(load('done'), style)
    expect(steps.map(step => step.key)).toEqual(shown.slice(1).map(step => step.key))
    expect(steps.map(step => step.ordinal)).toEqual(steps.map((_, index) => String(index + 1)))
    const summary = summarizeFirstSteps(load('done'), style)
    expect(summary).toMatchObject({ done: doneCount(steps), total: shown.length - 1 })
    expect(summary.steps.map(step => step.ordinal)).toEqual(steps.map(step => step.ordinal))
  })

  it.each(['todo', 'stalled', 'unknown', 'forbidden'] as const)('%s の間は1番に残し、件数にも入れる', state => {
    const summary = summarizeFirstSteps(load(state), style)
    expect(summary.steps[0]).toMatchObject({ key: 'accounts', ordinal: '1', done: false })
    expect(summary.total).toBe(summarizeFirstSteps(load('done'), style).total + 1)
  })
})

it('外すのはこの1枚だけ。ほかの済みの段は残す', () => {
  const steps = stepsForStyle(load('done', 'done'), 'standard')
  expect(steps.map(step => step.key)).toEqual(['attributes', 'friendAdd', 'scenario', 'firstMessage'])
  expect(steps.every(step => step.state === 'done')).toBe(true)
})
