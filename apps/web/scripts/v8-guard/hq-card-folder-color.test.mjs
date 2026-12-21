import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
for(const width of [1152,1440]) test(`統括のカードは名前の丸を外してフォルダアイコンで色を伝える ${width}`,async()=>{
  const browser=await connectGuardBrowser();let page
  try{
    page=await openFriendsHq(browser,'/hq?view=cards',width)
    await page.locator('article [data-icon-label][aria-label^="フォルダ："] svg').first().waitFor()
    const state=await page.evaluate(()=>{
      const cards=[...document.querySelectorAll('article')]
      return {cards:cards.length,dots:cards.reduce((n,c)=>n+c.querySelectorAll('[data-folder-dot]').length,0),
        colors:cards.flatMap(c=>[...c.querySelectorAll('[data-icon-label][aria-label^="フォルダ："]')].map(el=>({specified:el.style.getPropertyValue('--icon-label-color'),actual:getComputedStyle(el.querySelector('svg')).color}))) }
    })
    assert.ok(state.cards>0)
    assert.equal(state.dots,0)
    assert.ok(state.colors.some(c=>c.specified),'フォルダ色を指定したアイコンがある')
    await shot(page,'37da46f6',width)
  }finally{await page?.close();await browser.close()}
})
