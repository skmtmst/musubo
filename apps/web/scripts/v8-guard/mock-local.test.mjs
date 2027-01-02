import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mockFetch } from './mock-local.mjs'
import { initialRestaurantFollowupCard, readRestaurantFollowupCard } from '../../../../packages/shared/dist/restaurant-followup-card.js'

test('style GET is a real empty request stream and finishes successfully', async () => {
  const response = await mockFetch('GET', '/api/dashboard/style?account_id=visual-qa-account')
  assert.equal(response.status, 200)
  const body = JSON.parse(response.body)
  assert.equal(body.success, true)
  assert.equal(body.data.style, 'standard')
  assert.equal(typeof body.data.version, 'number')
})

test('style summary and existing GET routes still complete', async () => {
  for (const path of ['/api/dashboard/style/summary?account_id=visual-qa-account&style=restaurant', '/api/entry-routes?accountId=visual-qa-account']) {
    const response = await mockFetch('GET', path)
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(response.body).success, true)
  }
})

test('成果の一覧と集計に必要な模擬データがある', async () => {
  const range = 'from=2026-09-01&to=2026-10-01&lineAccountId=visual-qa-account'
  const list = JSON.parse((await mockFetch('GET', `/api/conversions/definitions?${range}&limit=100`)).body)
  const report = JSON.parse((await mockFetch('GET', `/api/conversions/report?${range}`)).body)
  assert.equal(list.success, true)
  assert.ok(list.data.items.length > 0)
  assert.equal(list.data.pagination.nextCursor, null)
  assert.equal(report.success, true)
  assert.ok(Array.isArray(report.data.byDefinition))
})


test('来店フォローの現在の読取応答は編集可能なカードと予約フォームを持つ',async()=>{
 const base='/api/restaurant-test/followups/visual-store?account_id=visual-qa-account'
 const read=async suffix=>{const response=await mockFetch('GET',base.replace('?',`${suffix}?`));assert.equal(response.status,200);const body=JSON.parse(response.body);assert.equal(body.success,true);return body.data}
 const page=await read(''),board=await read('/engines'),form=await read('/reservation-form')
 assert.equal(page.setup.notUsing,false)
 assert.deepEqual(board.legacyContents.map(row=>row.trigger),page.rows.map(row=>row.trigger))
 assert.equal(board.legacyContents.length,7)
 // 初期の内容は7つとも、編集画面が読み戻せるカード1枚。文だけの形・読み戻せないカードは直せない。
 for(const row of board.legacyContents){
  assert.deepEqual(row.content.messageParts.map(part=>part.messageType),['flex'],row.trigger)
  assert.deepEqual(readRestaurantFollowupCard(row.trigger,'flex',row.content.messageParts[0].messageContent),initialRestaurantFollowupCard(row.trigger),row.trigger)
 }
 assert.equal(form.version,0);assert.ok(form.definition.fields.some(field=>field.id==='name'&&field.required))
 const history=await read('/review-history');assert.deepEqual(history.invitations,[])
})
