// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AI_SCREENS } from '@line-crm/shared'
import { api } from '@/lib/api'
import { bookingApi } from '@/lib/api/booking'
import { eventsApi } from '@/lib/api/events'
import { reservationBoardApi } from '@/lib/api/helpers/reservation-board'
import { followupBoardApi } from '@/lib/api/helpers/restaurant-followup-board'
import { setMutationGate } from '@/lib/api/transport/mutation-gate'
import { restaurantGoogleApi } from '@/lib/restaurant-google-api'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { visitStampsApi } from '@/lib/visit-stamps-api'
import type { SaveCall } from './recipe'
import { AI_INPUT_RECIPES } from './recipes'

const body = {} as never
type Send = () => unknown
/** 画面が保存で呼ぶ物（送る順）と、保存に数えてはいけない物。口の道が変わったら、ここで分かる。 */
const CALLS: Record<string, { save: Send[]; finish?: Send; other?: Send[] }> = {
  tables: { save: [() => reservationBoardApi.saveFloor('a', { id: 'f' } as never), () => restaurantTestApi.createTable('a', body)], other: [() => restaurantTestApi.updateTable('a', 't', body), () => restaurantTestApi.deleteTable('a', 't')] },
  hours: { save: [() => restaurantGoogleApi.sendChange('a', 'c'), () => restaurantGoogleApi.saveHoursWorkspace('a', 1, body)], other: [() => restaurantGoogleApi.reviewHoursWorkspace('a', 1)] },
  inventory: { save: [() => restaurantTestApi.saveScopedInventoryAllocation('a', body)] },
  restaurant_menu: { save: [() => restaurantTestApi.createMenu('a', body)], other: [() => restaurantTestApi.updateMenu('a', 'm', body)] },
  booking_menu: { save: [() => bookingApi.createMenu('a', body, 'k')], other: [() => bookingApi.updateMenu('a', 'm', 1, body)] },
  booking_staff: { save: [() => bookingApi.createStaff('a', body)] },
  booking_hours: { save: [() => bookingApi.saveSettings('a', body)] },
  broadcast: { save: [() => api.broadcasts.create(body)], other: [() => api.broadcasts.preflight(body)] },
  scenario: { save: [() => api.scenarios.create(body)], finish: () => api.scenarios.addStep('s', body) },
  reminder: { save: [() => api.reminders.createDraft(body)], finish: () => api.reminders.saveDraft('r', body), other: [() => api.reminders.validateDraft('r')] },
  auto_reply: { save: [() => api.autoReplies.createDraft(body, 'k')], other: [() => api.autoReplies.validateDraft('r')] },
  friend_add: { save: [() => api.friendAddRules.createDraft(body, 'k')], finish: () => api.friendAddRules.saveDraft('r', body, 'k') },
  visit_followup: { save: [() => followupBoardApi.saveRow('a', 's', 'reservation_24h', body)], other: [() => followupBoardApi.test('a', 's', 'reservation_24h', 1), () => followupBoardApi.start('a', 's', 'reservation_24h', 1, 'h')] },
  coupon: { save: [() => api.broadcastMessageAssets.create(body)] },
  form: { save: [() => api.forms.createDraft('a', 'n', 'k'), () => api.forms.update('f', 'a', body)] },
  visit_stamp_reward: { save: [() => visitStampsApi.save('c', body), () => visitStampsApi.create(body)] },
  mileage: { save: [() => api.mileage.createRule(body), () => api.mileage.saveEarningRuleDraft('r', body)] },
  event: { save: [() => eventsApi.createEvent('a', body)] },
}

let sent: [string, string] | null = null
beforeAll(() => setMutationGate(async (method, path) => { sent = [method, path.split('?')[0]]; throw new Error('送らない') }))
afterAll(() => setMutationGate(null))
async function capture(send: Send): Promise<[string, string]> {
  sent = null
  await Promise.resolve().then(send).catch(() => {})
  expect(sent).not.toBeNull()
  return sent!
}
const matches = ([method, path]: SaveCall, [sentMethod, sentPath]: [string, string]) => method === sentMethod && path.test(sentPath)

describe('保存と見る口は、画面が本当に送る物と同じ', () => {
  it('すべての画面を確かめている', () => expect(Object.keys(CALLS).sort()).toEqual(AI_SCREENS.map((screen) => screen.key).sort()))

  it.each(Object.entries(CALLS))('%s', async (key, { save, finish, other = [] }) => {
    const recipe = AI_INPUT_RECIPES[key]
    expect(recipe.save).toHaveLength(save.length)
    for (const [index, send] of save.entries()) expect(matches(recipe.save[index], await capture(send))).toBe(true)
    expect(Boolean(recipe.finish)).toBe(Boolean(finish))
    if (finish) expect(matches(recipe.finish!, await capture(finish))).toBe(true)
    for (const send of other) {
      const call = await capture(send)
      expect(recipe.save.some((item) => matches(item, call)), call.join(' ')).toBe(false)
    }
  })
})
