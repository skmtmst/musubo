import type { AiValues } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import { holdAutosave, setMutationGate } from '@/lib/api/transport/mutation-gate'
import { aiInputApi } from './api'
import { pause } from './page-driver'
import type { AiInputRecipe } from './recipe'

export interface AiInputRun {
  id: string
  index: number
  total: number
  values: AiValues
  recipe: AiInputRecipe
  /** 続きの入力を開く。 */
  openNext: () => void
}

const POLL_MS = 200
/** 人数の計算や見本のように、何も残さない呼び出し。 */
const HARMLESS = /(?:preview|estimate|count|validate|check|impact|simulate|audience)[^/]*$/
/** 保存のボタンを押してから、確認の窓を経て送られるまでに待つ長さ。 */
const PRESS_LIFE_MS = 5 * 60_000
/** 保存に続く更新が終わるのを待ってから、次の入力を開く。 */
const QUIET_MS = 1200

let stopCurrent: (() => void) | null = null

/** 開いた画面へ値を入れ、人の保存を1回だけ通す。画面から離れたら、何も残さず終わる。 */
export function runAiInput(run: AiInputRun): () => void {
  stopCurrent?.()
  let alive = true
  let pressedAt = 0
  let settled = false
  /** 保存の印を取って、結果を待っている間。1回の保存で続けて送る更新は、そのまま通す。 */
  let holding: Promise<string> | null = null
  let sending = 0
  let lastSentAt = 0
  let stage = 0

  const onPress = (event: Event) => {
    // 人が押した時だけ。欄を入れる側の押下（isTrusted が偽）は、保存と見なさない。
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const pressed = event.target.closest('button,[role="button"]')
    const name = (pressed?.getAttribute('aria-label') ?? pressed?.textContent ?? '').replace(/\s+/g, '')
    if (pressed && run.recipe.saveButtons.test(name)) pressedAt = Date.now()
  }
  const inArea = () => run.recipe.area.some((path) => window.location.pathname.startsWith(path))
  const stop = () => {
    if (!alive) return
    alive = false
    document.removeEventListener('click', onPress, true)
    setMutationGate(null)
    holdAutosave(false)
    if (stopCurrent === stop) stopCurrent = null
  }
  stopCurrent = stop
  document.addEventListener('click', onPress, true)
  holdAutosave(true)

  setMutationGate(async (method, path) => {
    const pathname = new URL(path, 'https://localhost').pathname
    const follow = () => { sending += 1; return () => { sending -= 1; lastSentAt = Date.now() } }
    if (settled) return follow()
    if (!run.recipe.isSave(method, pathname) || HARMLESS.test(pathname)) return
    // 自動の下書き保存は、人がまだ何も保存していないので送らない。
    if (Date.now() - pressedAt > PRESS_LIFE_MS) throw new ApiError(400, 'まだ保存していません。中身を確かめて、保存を押してください。', 'ai_input_unsaved')
    if (holding) { await holding; return follow() }
    const mine = holding = aiInputApi.claim(run.id, run.index).then((res) => res.claim)
    const claim = await mine.catch((error: unknown) => {
      holding = null
      if (error instanceof ApiError && error.code === 'ai_input_saved') throw new ApiError(400, 'この入力は、もう保存されています。画面を開き直してください。', 'ai_input_saved')
      throw error
    })
    const done = follow()
    return (saved) => {
      settled ||= saved
      if (saved) holdAutosave(false)
      holding = null
      done()
      void aiInputApi.settle(run.id, claim, saved).catch(() => {})
    }
  })

  void (async () => {
    const waitUntil = async (done: () => unknown, limit: number) => {
      const until = Date.now() + limit
      while (alive && !done()) {
        if (Date.now() > until) return false
        await pause(POLL_MS)
      }
      return alive
    }
    if (!await waitUntil(inArea, 30_000)) { stop(); return }
    let awaySince = 0
    while (alive) {
      const away = !inArea()
      awaySince = away ? awaySince || Date.now() : 0
      const saved = settled && sending === 0 && Date.now() - lastSentAt > QUIET_MS
      const finished = stage >= run.recipe.stages.length
      if (saved && (finished || away)) {
        stop()
        if (finished && run.index + 1 < run.total) run.openNext()
        return
      }
      if (awaySince && Date.now() - awaySince > 3000 && sending === 0) { stop(); return }
      const next = run.recipe.stages[stage]
      if (!away && next?.ready()) {
        stage += 1
        // 画面が読み込みを終えて初めの値を入れてから、上に入れる。
        await waitUntil(() => !document.querySelector('main [aria-busy="true"]'), 5000)
        await pause(400)
        if (alive) await next.fill(run.values).catch(() => {})
      }
      await pause(POLL_MS)
    }
  })()
  return stop
}
