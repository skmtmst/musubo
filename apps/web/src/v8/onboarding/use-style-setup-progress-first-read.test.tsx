// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const net = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('./style-setup-progress', async (original) => ({ ...await original<typeof import('./style-setup-progress')>(), loadStyleSetupProgress: net.load }))
import { accountStyleUpdated } from '@/hooks/use-account-style'
import { useStyleSetupProgress } from './use-style-setup-progress'

const progress = (complete: boolean) => ({ style: 'salon', steps: { hours: { complete } } })
let answers: Array<(value: unknown) => void> = []
const settle = (index: number, complete: boolean) => act(async () => { answers[index](progress(complete)); await Promise.resolve() })
beforeEach(() => { answers = []; net.load.mockReset().mockImplementation(() => new Promise(resolve => { answers.push(resolve) })) })
afterEach(cleanup)

it('開いた時の読み込みの途中でタブへ戻っても、最初の答えを出してから一度だけ読み直す', async () => {
  const { result } = renderHook(() => useStyleSetupProgress('a', 'salon'))
  act(() => { document.dispatchEvent(new Event('visibilitychange')); document.dispatchEvent(new Event('visibilitychange')) })
  expect(answers).toHaveLength(1)
  await settle(0, false)
  expect(result.current.status).toBe('ready')
  expect(result.current.progress?.steps.hours?.complete).toBe(false)
  expect(answers).toHaveLength(2)
  await settle(1, true)
  expect(result.current.progress?.steps.hours?.complete).toBe(true)
})

it('読み込みの途中で保存した時は、保存の前に始まった答えを出さない', async () => {
  const { result } = renderHook(() => useStyleSetupProgress('a', 'salon'))
  act(() => accountStyleUpdated('a'))
  expect(answers).toHaveLength(2)
  await settle(0, true)
  expect(result.current.status).toBe('loading')
  await settle(1, false)
  expect(result.current.progress?.steps.hours?.complete).toBe(false)
})
