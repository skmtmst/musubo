// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_SCREENS } from '@line-crm/shared'

const api = vi.hoisted(() => ({ claim: vi.fn(), settle: vi.fn() }))
vi.mock('./api', () => ({ aiInputApi: api }))
import { ApiError } from '@/lib/api'
import { isAutosaveHeld, passMutationGate } from '@/lib/api/transport/mutation-gate'
import type { AiInputRecipe } from './recipe'
import { AI_INPUT_RECIPES } from './recipes'
import { runAiInput } from './runner'

const fill = vi.fn().mockResolvedValue(undefined)
const recipe: AiInputRecipe = { area: /^\/x/, save: [['POST', /^\/api\/x$/]], stages: [{ ready: () => true, fill }] }
const openNext = vi.fn()
const run = (over = {}) => runAiInput({ id: 'i', accountId: 'a', index: 0, total: 2, values: {}, recipe, openNext, ...over })
/** 人の押下だけが isTrusted になる。 */
const press = (trusted = true) => {
  document.body.innerHTML = '<button>次へ</button>'
  const event = new MouseEvent('click', { bubbles: true })
  if (trusted) Object.defineProperty(event, 'isTrusted', { value: true })
  document.querySelector('button')!.dispatchEvent(event)
}
const pass = async (method: string, path: string) => (await passMutationGate(method, path)) ?? (() => {})
const save = () => pass('POST', '/api/x')
const wait = (ms = 1500) => vi.advanceTimersByTimeAsync(ms)
let stop: () => void
let open = true

describe('AI の入力と保存', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    api.claim.mockResolvedValue({ claim: 'c' })
    api.settle.mockResolvedValue({})
    localStorage.setItem('lh_selected_account', 'a')
    window.history.replaceState(null, '', '/x')
    stop = run()
    await wait()
  })
  afterEach(() => { stop(); vi.useRealTimers(); document.body.innerHTML = '' })

  it('人が押すまで、保存も自動の下書き保存も通さない', async () => {
    expect(isAutosaveHeld()).toBe(true)
    await expect(save()).rejects.toMatchObject({ code: 'ai_input_unsaved' })
    press(false)
    await expect(save()).rejects.toMatchObject({ code: 'ai_input_unsaved' })
    expect(api.claim).not.toHaveBeenCalled()
  })

  it('人が押した保存は1回だけ印を取り、続けて送る更新はそのまま通す', async () => {
    press()
    const done = await save()
    ;(await pass('PUT', '/api/x/1'))('saved')
    done('saved')
    await save()
    expect(api.claim).toHaveBeenCalledTimes(1)
    expect(api.settle).toHaveBeenCalledWith('i', 'c', true)
    expect(isAutosaveHeld()).toBe(false)
  })

  it('断られた保存は手放し、もう一度保存できる', async () => {
    press()
    ;(await save())('failed')
    expect(api.settle).toHaveBeenCalledWith('i', 'c', false)
    ;(await save())('saved')
    expect(api.claim).toHaveBeenCalledTimes(2)
  })

  it('返事が分からない保存は、手放さず、続きも開かない', async () => {
    press()
    ;(await save())('unknown')
    await wait(5000)
    expect(api.settle).not.toHaveBeenCalled()
    expect(openNext).not.toHaveBeenCalled()
    api.claim.mockRejectedValue(new ApiError(409, 'x', 'ai_input_busy'))
    await expect(save()).rejects.toMatchObject({ code: 'ai_input_busy' })
  })

  it('2つに分けて送る画面は、最後の1つが通ってから保存ずみにする', async () => {
    stop()
    stop = run({ recipe: { ...recipe, save: [['POST', /^\/api\/x$/], ['PUT', /^\/api\/x\/1$/]] } })
    await wait()
    press()
    ;(await save())('saved')
    expect(api.settle).not.toHaveBeenCalled()
    ;(await pass('PUT', '/api/x/1'))('failed')
    expect(api.settle).toHaveBeenLastCalledWith('i', 'c', false)
    ;(await pass('PUT', '/api/x/1'))('saved')
    expect(api.settle).toHaveBeenLastCalledWith('i', 'c', true)
    expect(api.claim).toHaveBeenCalledTimes(2)
  })

  it('続けて何件も送る画面は、途中で断られたら保存ずみにしない', async () => {
    stop()
    stop = run({ recipe: { ...recipe, batch: true } })
    await wait()
    press()
    ;(await save())('saved')
    ;(await save())('failed')
    await wait(3000)
    expect(api.settle).toHaveBeenCalledTimes(1)
    expect(api.settle).toHaveBeenCalledWith('i', 'c', false)
    ;(await save())('saved')
    ;(await save())('saved')
    await wait(3000)
    expect(api.claim).toHaveBeenCalledTimes(2)
    expect(openNext).toHaveBeenCalledTimes(1)
  })

  it('保存に続く更新が断られたら、知らせを残して次へ移らない', async () => {
    press()
    ;(await save())('saved')
    ;(await pass('PUT', '/api/x/menus'))('failed')
    await wait(5000)
    expect(openNext).not.toHaveBeenCalled()
  })

  it('同じ画面で続きを確かめる物は、人が離れてから次を開く', async () => {
    stop()
    stop = run({ recipe: { ...recipe, stays: true } })
    await wait()
    press()
    ;(await save())('saved')
    await wait(5000)
    expect(openNext).not.toHaveBeenCalled()
    window.history.replaceState(null, '', '/list')
    await wait(1000)
    expect(openNext).toHaveBeenCalledTimes(1)
  })

  it('ほかの人が先に保存していたら、送らない', async () => {
    api.claim.mockRejectedValue(new ApiError(409, 'x', 'ai_input_saved'))
    press()
    await expect(save()).rejects.toMatchObject({ code: 'ai_input_saved' })
  })

  it('試し送り・人数の計算・ほかの物の更新は、印を取らずに通す', async () => {
    press()
    for (const [method, path] of [['POST', '/api/x/preflight'], ['POST', '/api/x/test'], ['PUT', '/api/x'], ['DELETE', '/api/x/1']]) await passMutationGate(method, path)
    expect(api.claim).not.toHaveBeenCalled()
  })

  it('ほかの店に切り替わっていたら保存しない', async () => {
    press()
    localStorage.setItem('lh_selected_account', 'b')
    await expect(save()).rejects.toMatchObject({ code: 'ai_input_other_account' })
  })

  it('保存できた印が残ってから続きを開く。残せなければ開かない', async () => {
    api.settle.mockRejectedValueOnce(new TypeError('offline'))
    press()
    ;(await save())('saved')
    await wait(4000)
    expect(api.settle).toHaveBeenCalledTimes(2)
    expect(openNext).toHaveBeenCalledTimes(1)

    stop = run()
    await wait()
    api.settle.mockRejectedValue(new TypeError('offline'))
    press()
    ;(await save())('saved')
    await wait(10_000)
    expect(openNext).toHaveBeenCalledTimes(1)
  })

  it('段に分かれた画面は、最後の段を人が保存してから続きを開く', async () => {
    stop()
    let second = false
    stop = run({ recipe: { ...recipe, finish: ['POST', /^\/api\/x\/steps$/], stages: [recipe.stages[0], { needed: () => true, ready: () => second, fill }] } })
    await wait()
    press()
    ;(await save())('saved')
    second = true
    await wait(5000)
    expect(fill).toHaveBeenCalledTimes(3)
    expect(openNext).not.toHaveBeenCalled()
    expect(isAutosaveHeld()).toBe(true)
    ;(await pass('POST', '/api/x/steps'))('saved')
    await wait(3000)
    expect(openNext).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['画面を離れたら', () => window.history.replaceState(null, '', '/y')],
    ['入力した窓を閉じたら', () => { open = false }],
  ])('%s、ふだんの保存に戻す', async (_, leave) => {
    stop()
    open = true
    stop = run({ recipe: { ...recipe, isOpen: () => open } })
    await wait()
    leave()
    await wait(3000)
    expect(isAutosaveHeld()).toBe(false)
    await save()
    expect(api.claim).not.toHaveBeenCalled()
  })

  it('入れている途中で例外が出ても、関所を残さない', async () => {
    stop()
    stop = run({ recipe: { ...recipe, stages: [{ ready: () => { throw new Error('x') }, fill }] } })
    await wait().catch(() => {})
    expect(isAutosaveHeld()).toBe(false)
  })
})

it('AI に見せる画面すべてに、入れ方がある', () => {
  expect(Object.keys(AI_INPUT_RECIPES).sort()).toEqual(AI_SCREENS.map((screen) => screen.key).sort())
  for (const screen of AI_SCREENS) expect(AI_INPUT_RECIPES[screen.key].area.test(screen.path), screen.path).toBe(true)
})
