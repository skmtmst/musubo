import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { mockFetch } from './mock-local.mjs'
import { TAG_DEFINITION_NEN_SUBSCRIPTION } from '../../../../scripts/visual-qa/fixtures.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
for(const width of [1152,1440]) test(`統括のタグに送信プレビューを出さない ${width}`,async()=>{
  const browser=await connectGuardBrowser();let page
  try{
    page=await openFriendsHq(browser,'/hq/friend-attributes?item=visual-hq-tpl-tag-vip&mode=detail',width, async (method,path) => {
      const r=await mockFetch(method,path)
      if(path==='/api/hq/templates/visual-hq-tpl-tag-vip'){const b=JSON.parse(r.body);b.data.definition={schemaVersion:1,tag:TAG_DEFINITION_NEN_SUBSCRIPTION.tag,folders:[]};r.body=JSON.stringify(b)}
      return r
    })
    await page.getByRole('region',{name:'版の履歴'}).waitFor()
    assert.equal(await page.getByRole('region',{name:'LINEでの見え方'}).count(),0)
    await shot(page,'e60efa2e',width)
    if(width===1152){
      await page.getByRole('button',{name:'タグの情報と操作',exact:true}).click()
      await page.getByRole('dialog',{name:'タグの情報と操作',exact:true}).waitFor()
      assert.equal(await page.getByRole('region',{name:'LINEでの見え方'}).count(),0)
      await shot(page,'e60efa2e-operations',width)
    }
  }catch(error){ if(page){console.log((await page.locator("main").innerText().catch(()=>page.locator("body").innerText())).slice(-5000));await shot(page,"failed-hq-tag-no-phone",width)} throw error }finally{await page?.close();await browser.close()}
})
