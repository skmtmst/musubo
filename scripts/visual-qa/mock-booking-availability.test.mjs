import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mockBookingAvailability } from './mock-booking-availability.mjs'
const fixtures = {default:{slots:['legacy']},rules:{slots:['store']},october:{slots:['october']}}
test('単件・日付・店舗設定の優先を保つ',()=>{
  assert.deepEqual(mockBookingAvailability(new URLSearchParams(),fixtures),fixtures.default)
  assert.deepEqual(mockBookingAvailability(new URLSearchParams({from:'2026-10-01'}),fixtures),fixtures.october)
  assert.deepEqual(mockBookingAvailability(new URLSearchParams({from:'2026-10-01',apply_store_rules:'1'}),fixtures),fixtures.rules)
})
test('一括のmenu_idsは重複と空を除きby_menuの器で返す',()=>{
  assert.deepEqual(mockBookingAvailability(new URLSearchParams({menu_ids:' a, b,a, ',from:'2026-10-01'}),fixtures),{by_menu:[{menu_id:'a',slots:['october']},{menu_id:'b',slots:['october']}]})
})
