// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_SCREENS } from '@line-crm/shared'

const send = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ aiInputApi: { claim: send, settle: vi.fn().mockResolvedValue({}) } }))
import { ApiError } from '@/lib/api'
import { isAutosaveHeld, passMutationGate } from '@/lib/api/transport/mutation-gate'
import { aiInputApi } from './api'
import { AI_INPUT_RECIPES } from './recipes'
import { runAiInput } from './runner'

const recipe = { area: ['/x'], saveButtons: /保存/, isSave: (_: string, path: string) => path.startsWith('/api/x'), stages: [{ ready: () => true, fill: vi.fn().mockResolvedValue(undefined) }] }
const openNext = vi.fn()
const run = (over = {}) => runAiInput({ id: 'i', index: 0, total: 2, values: {}, recipe, openNext, ...over })
/** 人の押下だけが isTrusted になる。 */
const press = (trusted = true) => {
  document.body.innerHTML = '<button>保存する</button>'
  const event = new MouseEvent('click', { bubbles: true })
  if (trusted) Object.defineProperty(event, 'isTrusted', { value: true })
  document.querySelector('button')!.dispatchEvent(event)
}
let stop: () => void

describe('AI の入力と保存', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); send.mockResolvedValue({ claim: 'c' }); window.history.replaceState(null, '', '/x'); stop = run() })
  afterEach(() => { stop(); vi.useRealTimers(); document.body.innerHTML = '' })

  it('人が保存を押すまで、保存も自動の下書き保存も通さない', async () => {
    expect(isAutosaveHeld()).toBe(true)
    await expect(passMutationGate('POST', '/api/x')).rejects.toBeInstanceOf(ApiError)
    press(false)
    await expect(passMutationGate('POST', '/api/x')).rejects.toBeInstanceOf(ApiError)
    expect(send).not.toHaveBeenCalled()
  })

  it('人が押した保存は1回だけ印を取り、続けて送る更新はそのまま通す', async () => {
    press()
    const done = await passMutationGate('POST', '/api/x')
    ;(await passMutationGate('PUT', '/api/x/1'))(true)
    done(true)
    await passMutationGate('PUT', '/api/x/2')
    expect(send).toHaveBeenCalledTimes(1)
    expect(aiInputApi.settle).toHaveBeenCalledWith('i', 'c', true)
    expect(isAutosaveHeld()).toBe(false)
  })

  it('保存に失敗したら、もう一度保存できる', async () => {
    press()
    ;(await passMutationGate('POST', '/api/x'))(false)
    expect(aiInputApi.settle).toHaveBeenCalledWith('i', 'c', false)
    ;(await passMutationGate('POST', '/api/x'))(true)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('ほかの人が先に保存していたら、送らない', async () => {
    send.mockRejectedValue(new ApiError(409, 'x', 'ai_input_saved'))
    press()
    await expect(passMutationGate('POST', '/api/x')).rejects.toMatchObject({ code: 'ai_input_saved' })
  })

  it('人数の計算やほかの画面の更新は止めない', async () => {
    await passMutationGate('POST', '/api/x/preview')
    await passMutationGate('POST', '/api/other')
    expect(send).not.toHaveBeenCalled()
  })

  it('保存できたら続きを開き、画面を離れたら何も残さない', async () => {
    await vi.advanceTimersByTimeAsync(1500)
    press()
    ;(await passMutationGate('POST', '/api/x'))(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(openNext).toHaveBeenCalledTimes(1)
    stop = run()
    window.history.replaceState(null, '', '/y')
    await vi.advanceTimersByTimeAsync(40_000)
    expect(isAutosaveHeld()).toBe(false)
    await passMutationGate('POST', '/api/x')
  })
})

it('AI に見せる画面すべてに、入れ方がある', () => {
  expect(Object.keys(AI_INPUT_RECIPES).sort()).toEqual(AI_SCREENS.map((screen) => screen.key).sort())
  for (const screen of AI_SCREENS) expect(AI_INPUT_RECIPES[screen.key].area.some((area) => screen.path.startsWith(area))).toBe(true)
})
