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

for (const width of [1024, 1152, 1440, 1920]) test(`広告の403は未設定案内、500は失敗として表示 ${width}`, async () => {
  const browser = await connectGuardBrowser()
  const page = await browser.newPage({ viewport: { width, height: 1200 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  try {
    if (output) await mkdir(output, { recursive: true })
    await page.addInitScript(() => {
      for (const [key, value] of Object.entries({ lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: 'K', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' })) localStorage.setItem(key, value)
    })
    await page.clock.setFixedTime(new Date('2026-10-01T03:00:00Z'))
    let adStatus = 403
    await stubApi(page, async (method, path) => new URL(path,base).pathname==='/api/ad-platforms'
      ? json({success:false,error:'unavailable',...(adStatus===403?{code:'FEATURE_DISABLED',featureId:'external_integrations'}:{})},adStatus) : mockFetch(method,path))
    await page.goto(`${base}/inflow-links`, { waitUntil: 'networkidle', timeout:60000 })
    await page.getByText('広告連携は利用対象外です', { exact: true }).waitFor()
    const card = page.locator('[data-kpi-density]').filter({ has: page.locator('[data-kpi-label]',{hasText:'広告とつないだ'}) })
    assert.ok((await card.innerText()).includes('未設定'))
    assert.equal(await card.getByRole('link').count(), 0)
    assert.equal(await card.getByText('読み込めませんでした', { exact: true }).count(), 0)
    const layout=await page.evaluate(scanLayoutOverflow)
    assert.equal(layout.pageX,false)
    assert.deepEqual(layout.cutAlert,[])
    assert.deepEqual(layout.overflow,[])
    assert.deepEqual(layout.outOfMain,[])
    if (output && [1152,1440].includes(width)) await page.screenshot({ path: resolve(output, `ads-forbidden-${width}.png`), fullPage: true })
    await card.getByRole('button', { name: /説明/ }).click()
    await page.getByText(/利用するには、管理者に広告連携の利用設定と閲覧権限を確認してください/).waitFor()
    adStatus=500
    await page.reload({waitUntil:'networkidle'})
    await card.getByText('読み込めませんでした',{exact:true}).waitFor()
    assert.equal(await page.getByText('広告連携は利用対象外です',{exact:true}).count(),0)
    if (output && [1152,1440].includes(width)) await page.screenshot({path:resolve(output,`ads-failure-${width}.png`),fullPage:true})
  } catch(error) {
    console.error('画面の状態',await page.locator('body').innerText())
    if(output) await page.screenshot({path:resolve(output,`failure-${width}.png`),fullPage:true})
    throw error
  } finally { await page.close(); await browser.close() }
})
