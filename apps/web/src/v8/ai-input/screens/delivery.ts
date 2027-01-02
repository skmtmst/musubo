import type { AiValues } from '@line-crm/shared'
import { button, choose, date, field, find, pause, pick, press, scope, time, type, visible, waitFor, words, write } from '../page-driver'
import type { AiInputRecipe } from '../recipe'

const editor = () => find('[contenteditable="true"],textarea')
/** 「〇〇 任意」のように閉じている欄は、開いてから入れる。 */
async function memo(value: unknown): Promise<void> {
  if (typeof value !== 'string') return
  if (!field('社内メモ')) await press('社内メモ')
  await type('社内メモ', value)
}

const broadcast: AiInputRecipe = {
  area: /^\/broadcasts\/new/, stays: true, save: [['POST', /^\/api\/broadcasts$/]],
  stages: [{ ready: () => field('配信名'), fill: async (values) => {
    await type('配信名', values.title)
    await memo(values.memo)
    if (!values.target) return
    await press('対象設定へ')
    await waitFor(() => button('メッセージ設定へ'))
    await choose(values.target === '友だち全員' ? '友だち全員に配信する' : 'タグで絞り込んで配信する')
    if (values.target !== '友だち全員') { await tag(String(values.tag)); return }
    if (!values.body) return
    await press('メッセージ設定へ')
    await waitFor(editor)
    await write(values.body)
    if (!values.timing) return
    await pause(400)
    await press('送信設定へ')
    await waitFor(() => button('配信前チェックへ'))
    await choose(values.timing)
    if (values.timing === '日時を指定して予約') {
      const [day, at] = String(values.at).split('T')
      await date('#bc-date', day)
      await time('#bc-time', at)
    }
  } }],
}
async function tag(name: string): Promise<void> {
  await pick('配信するタグ', name)
}

const scenario: AiInputRecipe = {
  area: /^\/scenarios\/(?:new|first-step)/, save: [['POST', /^\/api\/scenarios$/]], finish: ['POST', /^\/api\/scenarios\/[^/]+\/steps$/],
  stages: [
    { ready: () => window.location.pathname.startsWith('/scenarios/new') && field('シナリオ名'), fill: async (values) => {
      await type('シナリオ名', values.name)
      await choose(values.mode)
    } },
    { needed: (values) => Boolean(values.body), ready: () => window.location.pathname.startsWith('/scenarios/first-step') && editor(), fill: async (values) => {
      if (field('配信する時刻')) await time('配信する時刻', values.time)
      await write(values.body)
    } },
  ],
}

const reminder: AiInputRecipe = {
  area: /^\/reminders\/(?:new|edit)/, stays: true, save: [['POST', /^\/api\/reminders\/drafts$/]], finish: ['PUT', /^\/api\/reminders\/[^/]+\/draft$/],
  stages: [
    { ready: () => field('#v8-reminder-name'), fill: async (values) => {
      await type('#v8-reminder-name', values.name)
      await type('#v8-reminder-memo', values.memo)
      await choose(values.basis)
    } },
    { needed: (values) => Boolean(values.body ?? values.days ?? values.time), ready: () => window.location.pathname.startsWith('/reminders/edit') && field('基準日からの数'), fill: async (values) => {
      await type('基準日からの数', values.days)
      await time('送る時刻', values.time)
      await write(values.body)
    } },
  ],
}

const autoReply: AiInputRecipe = {
  area: /^\/auto-replies\/edit/, stays: true, save: [['POST', /^\/api\/auto-replies\/drafts$/]],
  stages: [{ ready: () => field('#wiz-name'), fill: async (values) => {
    await type('#wiz-name', values.name)
    await type('#wiz-memo', values.memo)
    await press('次へ：どんなときに動くか')
    await waitFor(() => field('#wiz-keywords'))
    await words('#wiz-keywords', values.keywords as readonly string[])
    await choose(values.match)
    await press('次へ：何を返すか')
    await waitFor(editor)
    await write(values.body)
  } }],
}

const friendAdd: AiInputRecipe = {
  area: /^\/inflow-links\/common\/rules\?(?:.*&)?view=(?:new|edit)/, stays: true, save: [['POST', /^\/api\/friend-add-rules\/drafts$/]], finish: ['PUT', /^\/api\/friend-add-rules\/[^/]+\/draft$/],
  stages: [
    { ready: () => field('#fa-name'), fill: async (values) => {
      await type('#fa-name', values.name)
      await choose(values.kind)
    } },
    { needed: (values) => Boolean(values.body), ready: () => !field('#fa-name') && editor(), fill: async (values) => { await write(values.body) } },
  ],
}

/** 案内のカードの見出しから、その案内の［変更する］を押す。 */
async function openFollowup(which: string): Promise<void> {
  const target = await waitFor(() => {
    const heading = [...scope().querySelectorAll<HTMLElement>('h2,h3,h4,strong,p,span')].filter(visible).find((element) => element.childElementCount === 0 && element.textContent?.trim() === which)
    let box = heading?.parentElement ?? null
    while (box && box !== scope()) {
      const change = button('変更する', box)
      if (change) return change
      box = box.parentElement
    }
    return null
  })
  target.click()
  await pause(200)
}
const followup: AiInputRecipe = {
  area: /^\/restaurant-test\/line-followup/, isOpen: () => find('[role=\"dialog\"]', undefined, document) ?? find('button', (element) => element.textContent?.trim() === '保存して作る' && !(element as HTMLButtonElement).disabled), save: [['POST', /^\/api\/restaurant-test\/followups\/[^/]+\/engines\/(?:initialize|[^/]+\/draft)$/]],
  stages: [{ ready: () => button('変更する'), fill: async (values: AiValues) => {
    await openFollowup(String(values.which))
    await waitFor(editor)
    await write(values.body, values.how === '終わりに足す' ? 'append' : 'replace')
  } }],
}

const coupon: AiInputRecipe = {
  area: /^\/coupons\/edit/, save: [['POST', /^\/api\/broadcast-message-assets$/]],
  stages: [{ ready: () => field('#te-coupon-title'), fill: async (values) => {
    await type('#te-coupon-title', values.name)
    await choose(values.type)
    if (values.type !== '設定なし') await type('#te-coupon-amount', values.amount)
    await type('#te-coupon-conditions', values.conditions)
    await type('#te-coupon-desc', values.description)
  } }],
}

export const DELIVERY_RECIPES: Record<string, AiInputRecipe> = {
  broadcast, scenario, reminder, auto_reply: autoReply, friend_add: friendAdd, visit_followup: followup, coupon,
}
