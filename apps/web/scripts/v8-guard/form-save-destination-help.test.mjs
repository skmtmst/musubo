import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
for(const width of [1152,1440]) for(const [name,route] of [['hq','/hq/form-submissions?mode=create'],['account','/form-submissions/edit?new=friends_hq_1209_test']]) test(`回答の保存先の説明を開く ${name} ${width}`,async()=>{
  const browser=await connectGuardBrowser();let page
  try{
    page=await openFriendsHq(browser,route,width)
    await page.getByRole('button',{name:'ラジオボタン 1つだけ選ぶ',exact:true}).click()
    await page.getByRole('button',{name:'答えを保存する先の説明'}).evaluate(el=>el.scrollIntoView({block:'center'}))
    await page.getByRole('button',{name:'答えを保存する先の説明'}).click()
    await page.getByText(/残すと絞り込みや差し込みに使えます/).waitFor()
    const help=await page.getByRole('button',{name:'答えを保存する先の説明'}).boundingBox()
    assert.ok(help && help.x+help.width<=width)
    await shot(page,`92079cea-${name}`,width)
  }catch(error){ if(page){console.log((await page.locator("main").innerText().catch(()=>page.locator("body").innerText())).slice(-5000));await shot(page,"failed-form-save-destination-help",width)} throw error }finally{await page?.close();await browser.close()}
})
