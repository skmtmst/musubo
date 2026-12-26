import type { AiValues } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import { holdAutosave, setMutationGate, type SaveOutcome } from '@/lib/api/transport/mutation-gate'
import { ACCOUNT_SELECTION_KEY } from '@/lib/hq-navigation'
import { aiInputApi } from './api'
import { pause, setDriverGuard } from './page-driver'
import type { AiInputRecipe, SaveCall } from './recipe'

export interface AiInputRun {
  id: string
  accountId: string
  index: number
  total: number
  values: AiValues
  recipe: AiInputRecipe
  /** 続きの入力を開く。 */
  openNext: () => void
}

const POLL_MS = 200
/** 画面を離れた・窓を閉じたと決めるまでの間。描き直しの一瞬では終わらせない。 */
const AWAY_MS = 1500
/** 保存に続く更新が終わるのを待ってから、次の入力を開く。 */
const QUIET_MS = 1200
/** 続けて送る保存の、次の1件までの間。 */
const BATCH_GAP_MS = 600
/** ボタンを押してから、確認の窓を経て送られるまでに待つ長さ。 */
const PRESS_LIFE_MS = 5 * 60_000

const WORDS = {
  ai_input_unsaved: 'まだ保存していません。中身を確かめて、保存を押してください。',
  ai_input_saved: 'この入力は、もう保存されています。画面を開き直してください。',
  ai_input_busy: '前の保存の結果を確かめています。同じ物ができていないか一覧で確かめて、1分ほど後にもう一度保存してください。',
  ai_input_other_account: 'ほかの店に切り替わっています。この入力の店に戻してから保存してください。',
} as const
const refuse = (code: keyof typeof WORDS) => new ApiError(400, WORDS[code], code)
const isCall = ([method, path, when]: SaveCall, sentMethod: string, sentPath: string) => method === sentMethod && path.test(sentPath) && (!when || Boolean(when()))
const selectedAccount = () => { try { return localStorage.getItem(ACCOUNT_SELECTION_KEY) } catch { return null } }

/** 保存できた印は、必ずサーバーに残す。残せないまま先へ進むと、同じ入力をもう一度保存できてしまう。 */
async function settleSaved(id: string, claim: string): Promise<boolean> {
  for (const wait of [0, 1000, 3000]) {
    if (wait) await pause(wait)
    try { await aiInputApi.settle(id, claim, true); return true } catch (error) {
      // 1回目が届いていて返事だけ失われた時は、印がもう無い。
      if (error instanceof ApiError && error.status < 500 && error.status > 0) return wait > 0
    }
  }
  return false
}

let stopCurrent: (() => void) | null = null

/** 開いた画面へ値を入れ、人の保存を1回だけ通す。画面から離れたら、何も残さず終わる。 */
export function runAiInput(run: AiInputRun): () => void {
  stopCurrent?.()
  const { recipe } = run
  const stages = recipe.stages.filter((stage) => stage.needed?.(run.values) ?? true)
  /** 段を最後まで入れた時だけ、最後の段の保存を待つ。 */
  const finish = stages.length === recipe.stages.length ? recipe.finish : undefined
  let alive = true
  let filling = true
  let filled = 0
  let pressedAt = 0
  /** 印の状態。open＝まだ、taking＝取っている・持っている、saved＝保存ずみ。 */
  let phase = 'open' as 'open' | 'taking' | 'saved'
  let claiming: Promise<string> | null = null
  let done = false
  let recorded = true
  let closing: Promise<unknown> | null = null
  let batchTimer: ReturnType<typeof setTimeout> | undefined
  let sending = 0
  let lastSentAt = 0

  const onPress = (event: Event) => {
    // 人が押した時だけ。欄を入れる側の押下（isTrusted が偽）は、保存と見なさない。
    if (event.isTrusted && !filling && event.target instanceof Element && event.target.closest('button,[role="button"]')) pressedAt = Date.now()
  }
  const inArea = () => recipe.area.test(window.location.pathname + window.location.search) && selectedAccount() === run.accountId
  const stop = () => {
    if (!alive) return
    alive = false
    clearTimeout(batchTimer)
    document.removeEventListener('click', onPress, true)
    setDriverGuard(null)
    setMutationGate(null)
    holdAutosave(false)
    if (stopCurrent === stop) stopCurrent = null
  }
  stopCurrent = stop
  document.addEventListener('click', onPress, true)
  setDriverGuard(() => alive && inArea())
  holdAutosave(true)

  const complete = () => { done = true; holdAutosave(false) }
  const close = (claim: string, saved: boolean) => {
    claiming = null
    phase = saved ? 'saved' : 'open'
    if (!saved) { closing = aiInputApi.settle(run.id, claim, false).catch(() => {}); return }
    recorded = false
    closing = settleSaved(run.id, claim).then((ok) => { recorded = ok })
    // 後の段が残っている間は、入れた文が人の確認の前に自動で残らないよう、休ませたままにする。
    if (!finish && filled >= stages.length) complete()
  }
  /** 送った更新の結果。印を持っている間は、保存の口の結果だけで決める。 */
  const settle = (call: number, isFinish: boolean, claim: string | null, outcome: SaveOutcome) => {
    if (phase === 'saved') {
      // 保存に続く更新が断られたら、知らせを見られるよう次へ移らない。もう一度通れば移る。
      if (outcome !== 'saved') done = false
      else if (isFinish ? filled >= stages.length : !finish && filled >= stages.length) complete()
      return
    }
    if (call < 0 || !claim) return
    clearTimeout(batchTimer)
    if (outcome === 'failed') close(claim, false)
    // 結果が分からない時は、印を手放さない。サーバーで切れるまで、もう一度の保存を止める。
    else if (outcome === 'unknown') { claiming = null; phase = 'open' }
    else if (recipe.anyOf || call === recipe.save.length - 1) {
      if (recipe.batch) batchTimer = setTimeout(() => { if (phase === 'taking') close(claim, true) }, BATCH_GAP_MS)
      else close(claim, true)
    }
  }
  const take = async (): Promise<string> => {
    await closing
    try { return (await aiInputApi.claim(run.id, run.index)).claim } catch (error) {
      claiming = null
      phase = 'open'
      throw error instanceof ApiError && (error.code === 'ai_input_saved' || error.code === 'ai_input_busy') ? refuse(error.code) : error
    }
  }

  setMutationGate(async (method, path) => {
    const sentPath = new URL(path, 'https://localhost').pathname
    const call = recipe.save.findIndex((item) => isCall(item, method, sentPath))
    const isFinish = Boolean(finish && isCall(finish, method, sentPath))
    let claim: string | null = null
    if (phase !== 'saved' && call >= 0) {
      // 人がまだ押していない更新は、この画面が自分で送った物。何も残さない。
      if (Date.now() - pressedAt > PRESS_LIFE_MS) throw refuse('ai_input_unsaved')
      if (selectedAccount() !== run.accountId) throw refuse('ai_input_other_account')
      phase = 'taking'
      clearTimeout(batchTimer)
      claiming ??= take()
      claim = await claiming
    }
    sending += 1
    return (outcome) => {
      sending -= 1
      lastSentAt = Date.now()
      settle(call, isFinish, claim, outcome)
    }
  })

  void (async () => {
    const waitUntil = async (ready: () => unknown, limit: number) => {
      const until = Date.now() + limit
      while (alive && !ready()) {
        if (Date.now() > until) return false
        await pause(POLL_MS)
      }
      return alive
    }
    try {
      if (!await waitUntil(inArea, 30_000)) return
      let goneSince = 0
      while (alive) {
        const away = !inArea()
        if (done && sending === 0 && Date.now() - lastSentAt > QUIET_MS && (!recipe.stays || away)) {
          await closing
          stop()
          if (recorded && run.index + 1 < run.total) run.openNext()
          return
        }
        const closed = filled >= stages.length && !done && recipe.isOpen && !recipe.isOpen()
        goneSince = away || closed ? goneSince || Date.now() : 0
        // 保存の途中なら、結果をサーバーへ残すまで少し長く待つ。
        if (goneSince && sending === 0 && Date.now() - goneSince > (phase === 'taking' ? AWAY_MS * 3 : AWAY_MS)) return
        const next = stages[filled]
        if (!away && next?.ready()) {
          filling = true
          // 画面が読み込みを終えて初めの値を入れてから、上に入れる。
          await waitUntil(() => !document.querySelector('main [aria-busy="true"]'), 5000)
          await pause(400)
          await next.fill(run.values).catch(() => {})
          filled += 1
          pressedAt = 0
          filling = false
        }
        await pause(POLL_MS)
      }
    } finally {
      stop()
    }
  })().catch(() => {})
  return stop
}
