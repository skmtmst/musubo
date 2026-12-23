import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
async function gap(page) {
  return page.evaluate(()=>{
    const body=document.querySelector('[data-shared-part="preparing-dialog"]')
    const link=[...document.querySelectorAll('[role="dialog"] a')].find(el=>el.textContent.includes('お知らせを見る'))
    return link.getBoundingClientRect().top-body.querySelector('p:last-of-type').getBoundingClientRect().bottom
  })
}
for(const width of [1152,1440]) test(`準備中の補足とお知らせボタンの間隔 ${width}`,async()=>{
  const browser=await connectGuardBrowser();let page
  try {
    // Instagramは提供済み。未提供のCSV操作から同じ共通窓を開く。
    page=await openFriendsHq(browser,'/analytics?tab=segments',width)
    await page.getByRole('button',{name:'全員を見る',exact:true}).click()
    await page.getByRole('dialog').getByRole('button',{name:'CSVで書き出す',exact:true}).click()
    const dialog=page.getByRole('dialog',{name:'現在準備中です'})
    await dialog.waitFor()
    const notice=dialog.getByRole('link',{name:'お知らせを見る',exact:true})
    if(process.env.V8_GUARD_PREPARING_GAP_FAULT==='1')await notice.evaluate(el=>el.style.marginTop='24px')
    const good=await gap(page)
    assert.ok(good>=8 && good<=20,`間隔 ${good}px`)
    await shot(page,'preparing-spacing',width)
    const originalMargin=await notice.evaluate(el=>el.style.marginTop)
    await notice.evaluate(el=>el.style.marginTop='24px')
    assert.ok(await gap(page)>20,'余分な24pxを戻すと検知する')
    await notice.evaluate((el,value)=>el.style.marginTop=value,originalMargin)
    const restored=await gap(page)
    assert.ok(restored>=8 && restored<=20,`復元した間隔 ${restored}px`)
  }catch(error){ if(page){console.log((await page.locator("main").innerText().catch(()=>page.locator("body").innerText())).slice(-5000));await shot(page,"failed-preparing-spacing",width)} throw error }finally{await page?.close();await browser.close()}
})
