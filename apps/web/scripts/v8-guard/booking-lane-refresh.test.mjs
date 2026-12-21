import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import { scanLayoutOverflow } from './layout-overflow.mjs'

const base = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4067'
const output = process.env.BOOKING_SHOTS
const json = (data, status = 200) => ({ status, headers: {}, body: JSON.stringify(data) })

for (const width of [1024, 1152, 1440, 1920]) test(`追加したエリアを卓の作成候補へ反映 ${width}`, async () => {
  const browser = await connectGuardBrowser()
  const page = await browser.newPage({ viewport: { width, height: 1200 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  try {
    if (output) await mkdir(output, { recursive: true })
    await page.addInitScript(() => {
      for (const [key, value] of Object.entries({ lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: 'K', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' })) localStorage.setItem(key, value)
    })
    await page.clock.setFixedTime(new Date('2026-10-01T03:00:00Z'))
    let added = false
    await stubApi(page, async (method, path) => {
      const url = new URL(path, base)
      if (url.pathname === '/api/restaurant-test/floors' && method === 'POST') { added = true; return json({ success: true, data: { id: 'lane-terrace' } }, 201) }
      const response = await mockFetch(method, path)
      if (url.pathname === '/api/restaurant-test/floors' && method === 'GET' && added) {
        const body = JSON.parse(response.body)
        assert.ok(body.data.length > 0)
        body.data.push({ ...body.data[0], id: 'lane-terrace', name: '追加したテラス', tables: [], fixtures: [], kind: 'floor', parentFloorId: null })
        return json(body)
      }
      return response
    })
    await page.goto(`${base}/restaurant-test/tables`, { waitUntil: 'networkidle', timeout:60000 })
    await page.getByRole('button', { name: '階・エリアを追加', exact: true }).click()
    const add = page.getByRole('dialog', { name: '階・エリアを追加', exact: true })
    await add.getByRole('textbox').fill('追加したテラス')
    await add.getByRole('button', { name: '階・エリアを追加', exact: true }).click()
    await page.getByRole('tablist',{name:'階・エリア',exact:true}).getByRole('tab', { name: '追加したテラス', exact: true }).waitFor()
    await page.getByRole('button', { name: '卓を作る', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '卓を作る', exact: true })
    await editor.getByRole('button', { name: /^階・エリア/ }).click()
    await page.getByRole('radio', { name: '追加したテラス', exact: true }).click()
    await page.getByRole('button', { name: '選択する', exact: true }).click()
    await editor.getByText('追加したテラス', { exact: true }).waitFor()
    const layout=await page.evaluate(scanLayoutOverflow)
    assert.equal(layout.pageX,false)
    assert.deepEqual(layout.cutAlert,[])
    assert.deepEqual(layout.overflow,[])
    assert.deepEqual(layout.outOfMain,[])
    if (output && [1152,1440].includes(width)) await page.screenshot({ path: resolve(output, `area-${width}.png`), fullPage: true })
    await editor.getByRole('button', { name: 'キャンセル', exact: true }).click()
  } catch(error) {
    console.error('画面の状態',await page.locator('body').innerText())
    if(output) await page.screenshot({path:resolve(output,`failure-${width}.png`),fullPage:true})
    throw error
  } finally { await page.close(); await browser.close() }
})
