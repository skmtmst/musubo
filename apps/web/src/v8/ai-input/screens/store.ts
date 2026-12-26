import type { AiValues } from '@line-crm/shared'
import { button, choose, date, days, field, find, pick, press, scope, time, type, waitFor, write, pause } from '../page-driver'
import type { AiInputRecipe } from '../recipe'

const tables: AiInputRecipe = {
  area: /^\/restaurant-test\/tables\?|^\/restaurant-test\/tables$/, isOpen: () => field('卓番', document), batch: true, save: [['PUT', /^\/api\/restaurant-test\/floors\/[^/]+$/], ['POST', /^\/api\/restaurant-test\/tables$/]],
  stages: [{ ready: () => button('卓を作る'), fill: async (values) => {
    await press('卓を作る')
    await waitFor(() => field('卓番'))
    await type('卓番', values.code)
    await type('表示名', values.name)
    await type('最小人数', values.min)
    await type('最大人数', values.max)
    await pick('階・エリア', values.floor)
    await choose(values.seat)
    if (values.seat !== 'カウンター') await choose(values.shape)
    const more = await waitFor(() => button('作成する数を増やす'))
    for (let count = 1; count < Number(values.count ?? 1); count += 1) { more.click(); await pause(20) }
  } }],
}

/** 変更内容の確認の画面か、送れなかった知らせが出ている間。 */
function reviewingHours(): unknown {
  return button('編集に戻る', document) ?? find('span', (element) => element.textContent === 'Googleに送信できませんでした', document)
}

const hours: AiInputRecipe = {
  area: /^\/settings\/google-hours/, isOpen: () => find('[role="dialog"]', undefined, document) ?? reviewingHours(),
  // 途中の案も同じ口で残るので、確認の画面で反映した時だけを保存と見る。
  save: [['POST', /^\/api\/restaurant-test\/google\/changes\/[^/]+\/send$/], ['PUT', /^\/api\/restaurant-test\/google\/hours\/workspace$/, reviewingHours]],
  stages: [{ ready: () => button('日付を指定'), fill: async (values) => {
    await press('日付を指定')
    await days(values.dates as readonly string[])
    await choose(values.mode)
    if (values.mode !== '休業する') {
      await time('開店 1', values.open)
      await time('閉店 1', values.close)
    }
  } }],
}

const inventory: AiInputRecipe = {
  area: /^\/restaurant-test\/inventory/, isOpen: () => field('LINEで受ける席数', document), save: [['PUT', /^\/api\/restaurant-test\/inventory\/allocation$/]],
  stages: [{ ready: () => button('この日の配分を変更'), fill: async (values) => {
    await date('在庫の日付', values.date)
    await waitFor(() => button('この日の配分を変更'))
    await press('この日の配分を変更')
    await type('LINEで受ける席数', values.line)
    await type('予約サイト', values.sites)
    await type('当日', values.walkin)
  } }],
}

const restaurantMenu: AiInputRecipe = {
  area: /^\/restaurant-test\/menu\/edit/, save: [['POST', /^\/api\/restaurant-test\/menu$/]],
  stages: [{ ready: () => field('#rs-menu-name'), fill: async (values) => {
    await type('#rs-menu-name', values.name)
    await type('#rs-menu-price', values.price)
    await type('#rs-menu-description', values.description)
  } }],
}

const bookingMenu: AiInputRecipe = {
  area: /^\/booking\/menus\/new/, save: [['POST', /^\/api\/booking\/admin\/menus$/]],
  stages: [{ ready: () => field('メニュー名'), fill: async (values) => {
    await type('メニュー名', values.name)
    await type('説明', values.description)
    await type('かかる時間', values.minutes)
    await type('金額', values.price)
  } }],
}

const bookingStaff: AiInputRecipe = {
  area: /^\/booking\/staff\/new/, save: [['POST', /^\/api\/booking\/admin\/staff$/]],
  stages: [{ ready: () => field('#bs-name'), fill: async (values) => {
    await type('#bs-name', values.name)
    await type('#bs-display', values.display)
    await type('#bs-role', values.role)
    await type('#bs-bio', values.bio)
    await type('#bs-fee', values.fee)
  } }],
}

/** 渡した曜日だけを、渡した時間帯の数にそろえて入れ直す。ほかの曜日には触らない。 */
async function weekday(day: string, rows: readonly AiValues[]): Promise<void> {
  const open = await waitFor(() => find('button', (element) => element.hasAttribute('aria-checked') && labelled(element, `${day}を開ける`)))
  if (open.getAttribute('aria-checked') !== 'true') { open.click(); await waitFor(() => field(`${day}の開始時刻（1区間目）`)) }
  const count = () => [...Array(4)].filter((_, index) => field(`${day}の開始時刻（${index + 1}区間目）`)).length
  while (count() > rows.length) { const before = count(); await press(`${day}の${before}区間目を削除する`); await waitFor(() => count() < before) }
  while (count() < rows.length) {
    const before = count()
    const copy = await waitFor(() => button(`${day}の時間をほかの曜日に写す`))
    // 「時間帯を足す」はどの曜日も同じ名前なので、写すボタンの並びから探す。
    let box: HTMLElement | null = copy.parentElement
    while (box && box !== scope() && !button('時間帯を足す', box)) box = box.parentElement
    if (!box) throw new Error('ai_input_field_not_found')
    button('時間帯を足す', box)!.click()
    await waitFor(() => count() > before)
  }
  for (const [index, row] of rows.entries()) {
    await time(`${day}の開始時刻（${index + 1}区間目）`, row.start)
    await time(`${day}の終了時刻（${index + 1}区間目）`, row.end)
    await type(`${day}の同時受付数（${index + 1}区間目）`, row.capacity)
  }
}
function labelled(element: HTMLElement, name: string): boolean {
  const ids = element.getAttribute('aria-labelledby')?.split(/\s+/) ?? []
  const labels = 'labels' in element ? [...((element as HTMLButtonElement).labels ?? [])] : []
  return [element.getAttribute('aria-label') ?? '', ...ids.map((id) => document.getElementById(id)?.textContent ?? ''), ...labels.map((label) => label.textContent ?? '')].join('').includes(name)
}

const bookingHours: AiInputRecipe = {
  area: /^\/booking\/staff\/shifts|^\/booking\/menus\?(?:.*&)?tab=hours/, save: [['PUT', /^\/api\/booking\/admin\/settings$/]],
  stages: [{ ready: () => button('開ける時間を保存') ?? button('受付枠を作る'), fill: async (values) => {
    const rows = values.days as readonly AiValues[]
    for (const day of new Set(rows.map((row) => String(row.weekday)))) await weekday(day, rows.filter((row) => row.weekday === day))
  } }],
}

export const STORE_RECIPES: Record<string, AiInputRecipe> = {
  tables, hours, inventory, restaurant_menu: restaurantMenu, booking_menu: bookingMenu, booking_staff: bookingStaff, booking_hours: bookingHours,
}
