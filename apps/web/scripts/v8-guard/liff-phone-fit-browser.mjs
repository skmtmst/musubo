import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import { PARITY_INIT } from '../../../../scripts/visual-qa/v8-parity.mjs'
import { waitForDateVisibility, fetchPreviewRoute } from './preview-readiness.mjs'
import scanOwnerRules from './owner-rules-browser.mjs'

export async function phoneFitGeometry(phone) {
  return phone.evaluate(el => {
    const box = el.getBoundingClientRect(), root = el.closest('[data-liff-phone-frame]'), rootBox=root.getBoundingClientRect()
    let top = 0, bottom = innerHeight, left = 0, right = innerWidth, scrollable = false
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent), rect = parent.getBoundingClientRect()
      // display:contentsは箱を作らず、overflowの切り抜き枠にもならない。
      if (css.display === 'contents') continue
      if (/auto|scroll|hidden|clip/.test(css.overflowY)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom) }
      if (/auto|scroll/.test(css.overflowY) && parent.scrollHeight > parent.clientHeight + 1) scrollable = true
      if (/auto|scroll|hidden|clip/.test(css.overflowX)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right) }
    }
    return { width: box.width, height: box.height, top: box.top, bottom: box.bottom, left: box.left, right: box.right, availableWidth: rootBox.width, centerOffset: Math.abs((box.left+box.right-rootBox.left-rootBox.right)/2), clipTop: top, clipBottom: bottom, clipLeft: left, clipRight: right, scrollable }
  })
}
export function assertPhoneFits(box) {
  assert.ok(Math.abs(box.width / box.height - 330 / 690) < .001, `端末の縦横比: ${JSON.stringify(box)}`)
  assert.ok(Math.abs(box.width - Math.min(330, box.availableWidth)) < 1, `高さで縮めず本文の幅を使う: ${JSON.stringify(box)}`)
  assert.ok(box.centerOffset < 1, `本文の中央に端末を置く: ${JSON.stringify(box)}`)
  assert.ok(box.left >= box.clipLeft - 1 && box.right <= box.clipRight + 1, `端末の横が隠れる: ${JSON.stringify(box)}`)
}
async function waitForPhoneFit(phone) {
  // ResizeObserverとiframeからのサイズ通知が反映された実寸を待つ。
  await expect(async () => {
    assertPhoneFits(await phoneFitGeometry(phone))
    // 外枠だけ先に伸びても、iframe内の高さが追いつくまでは測らない。
    for (const frame of await phone.locator('iframe').all()) {
      const { height, expectedHeight } = await frame.evaluate(el => {
        const viewport = el.parentElement
        const scale = viewport.clientWidth / el.offsetWidth
        return { height: el.style.height, expectedHeight: `${Math.ceil(viewport.clientHeight / scale)}px` }
      })
      assert.equal(height, expectedHeight, 'iframeへ現在の表示枠の高さが反映される')
    }
  }).toPass({ timeout: 5000 })
}
async function assertPhoneEndReachable(phone) {
  await phone.evaluate(el => el.scrollIntoView({ block: 'end' }))
  let box
  await expect(async () => {
    box = await phoneFitGeometry(phone)
    assertPhoneFits(box)
    assert.ok(box.bottom > box.clipTop && box.bottom <= box.clipBottom + 1, `外側を送ると端末の最下部まで見える: ${JSON.stringify(box)}`)
  }).toPass({ timeout: 5000 })
  return box
}

export async function verifyCustomerLookPhoneFit(browser, baseUrl) {
  const page = await browser.newPage(), errors = [], writes = []
  page.on('pageerror', e => errors.push(e.message))
  await stubApi(page, async (method, path) => {
    if (!['GET', 'OPTIONS'].includes(method)) { writes.push(path); return { status: 403, body: '{}' } }
    const response = await mockFetch(method, path)
    if (method === 'GET' && path.startsWith('/api/dashboard/style')) {
      const body = JSON.parse(response.body)
      body.data = { ...body.data, style: 'restaurant', styleSelected: true, styleMode: 'configured' }
      return { ...response, body: JSON.stringify(body) }
    }
    if (method === 'GET' && path.startsWith('/api/account-settings/customer-look')) return { status: 200, body: JSON.stringify({ success: true, data: { look: { preset: 'natural', headingFont: 'default', primaryColor: null, backgroundColor: null }, version: 1 } }) }
    return response
  })
  await page.route('**/customer-booking-preview/**', async route => {
    const response = await fetchPreviewRoute(route)
    await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } })
  })
  await page.addInitScript(init => { if (window.parent === window) for (const [key, value] of Object.entries(init)) localStorage.setItem(key, value) }, PARITY_INIT)
  try {
    for (const width of [1024, 1152, 1280, 1440, 1920]) for (const height of [1000, 720]) {
      console.log('phone fit', width, height)
      await page.setViewportSize({ width, height })
      await page.goto(baseUrl + '/settings/customer-look'); await page.waitForLoadState('networkidle')
      const opener = page.getByRole('button', { name: 'プレビューを開く', exact: true })
      const narrow = await opener.isVisible()
      if (narrow) {
        await expect(opener).toHaveAttribute('aria-expanded', 'false')
        await opener.click()
        await expect(page.getByRole('button', { name: 'プレビューを閉じる', exact: true })).toHaveAttribute('aria-expanded', 'true')
      }
      const preview = page.getByRole('complementary', { name: 'プレビュー', exact: true })
      await expect(preview).toBeVisible()
      assert.equal(await page.getByRole('dialog', { name: 'プレビュー', exact: true }).count(), 0, '同じ見本を画面内で開き、複製した窓は作らない')
      const tabList = await preview.getByRole('tablist', { name: '見本の画面', exact: true }).elementHandle()
      assert.equal(await preview.getByRole('heading', { name: 'お客さまの見え方', exact: true }).count(), 1)
      assert.equal(await preview.getByRole('button', { name: '大きく見る', exact: true }).count(), 1)
      assert.equal(await preview.getByRole('button', { name: 'お客さまの見え方の説明', exact: true }).count(), 1)
      assert.equal(await preview.getByText('操作できる見本です。予約や通知は送られません。', { exact: true }).count(), 0)
      for (const tab of ['予約', '回答フォーム', '予約の履歴', '来店スタンプ']) {
        await preview.getByRole('tab', { name: tab, exact: true }).click()
        const phone = preview.locator('[data-liff-phone-frame] [data-line-preview-part="device-frame"]').first()
        await phone.waitFor(); await waitForPhoneFit(phone)
        assertPhoneFits(await phoneFitGeometry(phone))
        await assertPhoneEndReachable(phone)
      }
      if (narrow) {
        const closePreview = page.getByRole('button', { name: 'プレビューを閉じる', exact: true })
        await closePreview.click()
        await preview.waitFor({ state: 'hidden' })
        await expect(opener).toHaveAttribute('aria-expanded', 'false')
        assert.equal(await opener.evaluate(el => document.activeElement === el), true)
        assert.equal(await tabList.evaluate(el => el.isConnected), true, '畳んでも見本を作り直さない')
        await opener.click()
        await expect(preview).toBeVisible()
        assert.equal(await preview.getByRole('tablist', { name: '見本の画面', exact: true }).evaluate((el, original) => el === original, tabList), true, '開き直しても同じ見本を使う')
        await expect(preview.getByRole('tab', { name: '来店スタンプ', exact: true })).toHaveAttribute('aria-selected', 'true')
        await closePreview.click()
        await preview.waitFor({ state: 'hidden' })
      }
      // 広い右欄で開いた同じ窓を各幅へ変え、狭い幅でも実物大の上限と外側スクロールを保つ。
      await page.setViewportSize({ width: 1440, height })
      const aside = page.getByRole('complementary', { name: 'プレビュー', exact: true })
      await aside.getByRole('tab', { name: '予約', exact: true }).click()
      const enlarge = aside.getByRole('button', { name: '大きく見る', exact: true })
      const bookingFrame = await aside.locator('iframe').elementHandle()
      await enlarge.click(); await page.setViewportSize({ width, height })
      const dialog = page.getByRole('dialog', { name: 'お客さまの見え方', exact: true })
      const body = dialog.locator('[data-window-body]')
      assert.equal(await dialog.locator('iframe').evaluate((el, original) => el === original, bookingFrame), true, '拡大しても表示済みのiframeを作り直さない')
      assert.equal(await body.getByRole('heading', { name: 'お客さまの見え方', exact: true }).count(), 0)
      assert.equal(await body.getByRole('button', { name: '大きく見る', exact: true }).count(), 0)
      assert.equal(await body.getByText('操作できる見本です。予約や通知は送られません。', { exact: true }).count(), 0)
      for (const tab of ['予約の履歴', '回答フォーム', '来店スタンプ', '予約']) {
        await dialog.getByRole('tab', { name: tab, exact: true }).click()
        const phone = dialog.locator('[data-line-preview-part="device-frame"]')
        await phone.waitFor(); await waitForPhoneFit(phone)
        assertPhoneFits(await phoneFitGeometry(phone))
      }
      const phone = dialog.locator('[data-line-preview-part="device-frame"]')
      const frame = dialog.frameLocator('iframe'), days = frame.getByRole('radiogroup', { name: '日にち', exact: true })
      // 人数は未選択で開く。お客さまと同じ順に、人数を選んでから日にちを出す。
      await frame.getByText('人数を選ぶと、空いている日が出ます', { exact: true }).waitFor()
      assert.equal(await days.count(), 0, '人数を選ぶ前に日にちを出さない')
      const addGuest = frame.getByRole('button', { name: '人数を増やす', exact: true })
      await addGuest.press('Enter')
      await frame.getByText('1名', { exact: true }).waitFor()
      await addGuest.press('Enter')
      await frame.getByText('2名', { exact: true }).waitFor()
      await days.waitFor(); await waitForPhoneFit(phone)
      const good = await phoneFitGeometry(phone)
      assertPhoneFits(good)
      assert.ok(Math.abs(good.width - 330) < 1, '本文の幅が足りれば高さによらず実物大')
      await body.evaluate(el => { el.scrollTop = 0 })
      // iframeのtransformと外側zoomを合わせた実座標でマウスを押す。
      const iframeBox = await dialog.locator('iframe').boundingBox()
      // 日にちの帯は横に流せるので、いま帯の中に全部見えている日だけを対象にする。
      const lastVisible = await days.evaluate(group => { const band = group.getBoundingClientRect(); return [...group.children].findLastIndex(day => { const box = day.getBoundingClientRect(); return box.left >= band.left - 1 && box.right <= band.right + 1 }) })
      assert.ok(lastVisible >= 5, '日にちの帯に6日以上が全部見える')
      const picked = days.getByRole('radio').nth(lastVisible)
      const target = await picked.evaluate(el => { const r = el.getBoundingClientRect(); return { x:r.left+r.width/2, y:r.top+r.height/2, width:innerWidth } })
      const factor = iframeBox.width / target.width
      await page.mouse.click(iframeBox.x + target.x * factor, iframeBox.y + target.y * factor)
      await expect(picked).toHaveAttribute('aria-checked', 'true')
      await waitForPhoneFit(phone)
      const dateVisible = () => days.evaluate(group => { const band = group.getBoundingClientRect(), shown = [...group.children].filter(day => { const box = day.getBoundingClientRect(); return box.left >= band.left - 1 && box.right <= band.right + 1 }); return shown.length >= 6 && shown.every(day => {
        const box = day.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.bottom - 2)
        return box.bottom <= innerHeight && hit && day.contains(hit)
      }) })
      await waitForDateVisibility(dateVisible, true)
      assert.equal(await dateVisible(), true, '日付の下部を次へ帯が覆わない')
      await phone.evaluate(el => { el.style.height = '410px' })
      await waitForDateVisibility(dateVisible, false)
      const broken = await phoneFitGeometry(phone)
      assert.throws(() => assertPhoneFits(broken), /縦横比/, '短い器への逆変異を検出する')
      assert.equal(await dateVisible(), false, '短い器で日付が固定帯に隠れる故障を検出する')
      await phone.evaluate(el => { el.style.height = '' })
      await waitForPhoneFit(phone)
      await waitForDateVisibility(dateVisible, true)
      assert.equal(await dateVisible(), true)
      await assertPhoneEndReachable(phone)
      if (height === 720) assert.ok(await body.evaluate(el => el.scrollHeight > el.clientHeight), '縦が不足すると本文をスクロールできる')
      const enlargedFrame = await dialog.locator('iframe').elementHandle()
      await page.setViewportSize({ width: 1440, height })
      await dialog.getByRole('button', { name: '閉じる', exact: true }).first().click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await enlarge.evaluate(el => document.activeElement === el), true, '開いた操作へ焦点が戻る')
      assert.equal(await aside.locator('iframe').evaluate((el, original) => el === original, enlargedFrame), true, '拡大を閉じても操作中のiframeを保つ')
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(writes, [], '予約や通知を送信しない')
  } finally { await page.close() }
}

export async function verifyLiffConsumers(browser, baseUrl) {
  const page = await browser.newPage()
  await stubApi(page, mockFetch)
  await page.addInitScript(init => { for (const [key,value] of Object.entries(init)) localStorage.setItem(key,value) }, PARITY_INIT)
  try {
    for (const [width,height] of [[1152,720],[1280,800],[1440,900]]) for (const route of ['/booking/menus/new','/booking/staff/new','/booking/staff/shifts?staff_id=bs-1','/form-submissions/edit?id=form-1','/restaurant-test/line-followup']) {
      await page.setViewportSize({width,height})
      await page.goto(baseUrl+route); await page.waitForLoadState('networkidle')
      const phones = page.locator('[data-liff-phone-frame] [data-line-preview-part="device-frame"]:visible')
      if (!await phones.count()) await page.locator('main [class*="asideToggle"] button:visible,main [class*="launcher"] button:visible').filter({hasText:/見え方|予約画面|プレビュー/}).first().click()
      await phones.first().waitFor()
      assert.ok(await phones.count(), route+': 実際の画面にLIFF見本がある')
      for (const phone of await phones.all()) {
        await expect(async () => {
          const box = await phoneFitGeometry(phone)
          const sizing = await phone.evaluate(el => ({mode:el.dataset.heightMode,height:el.offsetHeight}))
          assert.equal(sizing.mode, 'compact', route+': 通常の見本は内容に合わせる')
          assert.ok(sizing.height >= 410, route+': 器の下限は410 '+JSON.stringify(sizing))
          assert.ok(box.width <= Math.min(330,box.availableWidth)+1, route+': 横幅を器に収める')
        }).toPass({ timeout: 5000 })
        // 一覧内の見本はページを送り、右欄・窓の見本は操作の前で収める。
        await phone.evaluate(el=>el.scrollIntoView({block:'nearest'}))
        await expect(async () => {
          const visible = await phoneFitGeometry(phone)
          assert.ok(visible.top >= visible.clipTop-1 && visible.bottom <= visible.clipBottom+1, route+': 器の全体を確認できる '+JSON.stringify(visible))
        }).toPass({ timeout: 5000 })
        // 補助情報が長い欄は、従来どおり外側を送って確認操作まで到達できる。
        const actions = await phone.evaluate(async el=>{
          const root=el.closest('[data-liff-phone-frame]'),region=root.closest('aside,[role="dialog"]'),top=el.getBoundingClientRect().top
          const controls=region ? [...region.querySelectorAll('a,button')].filter(action=>!root.contains(action) && action.getBoundingClientRect().top>top && action.getBoundingClientRect().width>0) : []
          const results=[]
          for(const action of controls) {
            action.scrollIntoView({block:'nearest'})
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
            const box=action.getBoundingClientRect()
            let start=0,end=innerHeight
            for(let parent=action.parentElement;parent;parent=parent.parentElement) if(/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)) {
              const bounds=parent.getBoundingClientRect();start=Math.max(start,bounds.top);end=Math.min(end,bounds.bottom)
            }
            results.push({text:action.textContent,visible:box.top>=start-1 && box.bottom<=end+1})
          }
          return results
        })
        assert.ok(actions.every(action=>action.visible),route+': 外側を送ると確認操作の末端まで見える '+JSON.stringify(actions))
        const scrolling = await phone.locator('[data-phone-preview-content]').evaluate(content => {
          const areas = [content,...content.querySelectorAll('*')].filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)
          return areas.map(el => {
            el.scrollTop=el.scrollHeight
            const end=el.lastElementChild?.getBoundingClientRect(),box=el.getBoundingClientRect()
            return { scrollTop:el.scrollTop, bottom:end?.bottom, viewportBottom:box.bottom }
          })
        })
        for(const area of scrolling) assert.ok(area.scrollTop>0 && (area.bottom ?? 0)<=area.viewportBottom+1, route+': 中のスクロールで最後の行まで見える')
      }
    }
  } finally { await page.close() }
}

export async function verifyPhoneShadowRoom(browser, baseUrl) {
  const page = await browser.newPage()
  await stubApi(page, mockFetch)
  await page.addInitScript(init => { for (const [key,value] of Object.entries(init)) localStorage.setItem(key,value) }, PARITY_INIT)
  const clips = async () => (await page.evaluate(scanOwnerRules)).filter(f => f.kind === 'shadow-clip' && f.target.includes('line-preview_phone'))
  try {
    for (const width of [1152,1440,1920]) {
      await page.setViewportSize({width,height:900})
      await page.goto(baseUrl+'/restaurant-test/line-followup'); await page.waitForLoadState('networkidle')
      assert.deepEqual(await clips(), [], `端末の影も切らない ${width}`)
      if (width === 1440) {
        const phone = page.getByRole('group', {name:'来店後のお礼の端末見本',exact:true})
        const original = await phone.evaluate(async el => {
          const wrap=el.parentElement, sample=el.closest('section').parentElement
          const state={zoom:wrap.style.zoom,sampleStyle:sample.style.cssText}
          // 小さい見本の幅上限も外し、影の余白を使い切る故障を作る。
          sample.style.maxWidth='none'
          // 幅変更へのResizeObserverとReactの反映を先に済ませ、故障の倍率を上書きさせない。
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          return state
        })
        await phone.evaluate(async el => {
          el.parentElement.style.zoom=String(el.closest('section').clientWidth / el.offsetWidth)
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        })
        assert.ok((await clips()).length > 0, '影の余白を外すと切れを検出する')
        await phone.evaluate(async (el,state) => {
          el.closest('section').parentElement.style.cssText=state.sampleStyle
          el.parentElement.style.zoom=state.zoom
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        }, original)
        assert.deepEqual(await clips(), [], '影の余白を戻すと切れがなくなる')
      }
      console.log(`phone shadows ${width}: healthy / missing room rejected / restored`)
    }
  } finally { await page.close() }
}
