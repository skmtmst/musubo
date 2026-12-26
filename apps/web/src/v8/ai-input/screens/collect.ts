import type { AiValues } from '@line-crm/shared'
import { button, date, field, find, pause, pick, press, time, type, waitFor } from '../page-driver'
import type { AiInputRecipe } from '../recipe'

const KINDS: Record<string, string> = { '1行の文字': '1行で書く', '長い文字': '自由に書く', '1つ選ぶ': 'ラジオボタン', 'いくつでも選ぶ': 'チェックボックス' }

const form: AiInputRecipe = {
  area: ['/form-submissions'], saveButtons: /保存|公開/, isSave: (_, path) => /^\/api\/forms/.test(path),
  stages: [{ ready: () => field('#fe-name'), fill: async (values) => {
    await type('#fe-name', values.name)
    for (const row of values.questions as readonly AiValues[]) await question(row)
  } }],
}
async function question(row: AiValues): Promise<void> {
  const before = document.querySelectorAll('[id^="fe-q-"]').length
  await press(KINDS[String(row.kind)]!)
  await waitFor(() => document.querySelectorAll('[id^="fe-q-"]').length !== before || field('質問'))
  await pause(200)
  await type('質問', row.question)
  const options = (row.options as readonly string[] | undefined) ?? []
  for (const [index, value] of options.entries()) {
    if (!field(`選択肢${index + 1}`)) { await press('選択肢を足す'); await waitFor(() => field(`選択肢${index + 1}`)) }
    await type(`選択肢${index + 1}`, value)
  }
}

const visitStampReward: AiInputRecipe = {
  area: ['/visit-stamps'], saveButtons: /^足す$|保存/, isSave: (_, path) => /^\/api\/visit-stamps/.test(path),
  stages: [{ ready: () => button('特典'), fill: async (values) => {
    await press('特典')
    await press('特典を足す')
    await waitFor(() => field('#vs-reward-name'))
    await type('#vs-reward-name', values.name)
    await type('#vs-reward-stamps', values.stamps)
  } }],
}

const mileage: AiInputRecipe = {
  area: ['/mileage/earning-rules/new'], saveButtons: /保存/, isSave: (_, path) => /^\/api\/mileage/.test(path),
  stages: [{ ready: () => field('#er-name'), fill: async (values) => {
    await type('#er-name', values.name)
    await pick('きっかけ', values.trigger)
    await type('#er-amount', values.amount)
  } }],
}

const event: AiInputRecipe = {
  area: ['/events/new'], saveButtons: /保存|公開/, isSave: (_, path) => /^\/api\/events/.test(path),
  stages: [{ ready: () => field('#ev-new-name'), fill: async (values) => {
    await type('#ev-new-name', values.name)
    await type('#ev-new-desc', values.description)
    await type('#ev-new-venue', values.venue)
    await date('#ev-new-date', values.date)
    await time('#ev-new-start', values.start)
    await time('#ev-new-end', values.end)
    await type('#ev-new-cap', values.capacity)
  } }],
}

export const COLLECT_RECIPES: Record<string, AiInputRecipe> = { form, visit_stamp_reward: visitStampReward, mileage, event }
