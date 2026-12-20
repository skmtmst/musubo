import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
async function inOrder(page) {
  return page.evaluate(() => {
    const heads=['ff-type','ff-values'].map(id=>document.getElementById(id))
    if(heads.some(el=>!el))return false
    const r=heads.map(el=>el.getBoundingClientRect())
    return r[0].top<r[1].top && Math.abs(r[0].left-r[1].left)<5 && !document.getElementById('ff-more-types') && !document.querySelector('[data-template-region="preview"]')
  })
}
for(const width of [1152,1440]) for(const [name,route] of [['new','/tags/fields/new'],['edit','/tags/fields/edit?id=field-birthday']]) test(`友だち情報の種類・値の扱いは本文の順番 ${name} ${width}`,async()=>{
  const browser=await connectGuardBrowser();let page
  try {
    page=await openFriendsHq(browser,route,width)
    await page.locator('#ff-values').waitFor()
    assert.equal(await inOrder(page),true)
    await shot(page,`b6e17b25-${name}`,width)
    await page.locator("#ff-values").scrollIntoViewIfNeeded()
    await shot(page,`b6e17b25-${name}-values`,width)
    await page.locator('#ff-values').evaluate(el=>el.style.transform='translateX(60px)')
    assert.equal(await inOrder(page),false,'右へ分けると検知する')
  }finally{await page?.close();await browser.close()}
})
