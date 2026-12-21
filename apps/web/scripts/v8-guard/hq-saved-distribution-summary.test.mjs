import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
for(const width of [1152,1440]) test(`保存後の配布窓は選択件数だけを表示 ${width}`,async()=>{
  const browser=await connectGuardBrowser();let page
  try{
    page=await openFriendsHq(browser,'/hq/form-submissions?mode=create',width)
    await page.route('**/api/hq/templates',async route=>{
      if(route.request().method()!=='POST')return route.fallback()
      const input=route.request().postDataJSON()
      await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{template:{id:'visual-hq-tpl-form',name:input.name,template_type:'form',revision:1,updated_at:'2026-12-09T00:00:00Z',folder_id:null},definition:input.definition}})})
    })
    await page.getByLabel('フォーム名',{exact:true}).fill('保存窓の確認')
    await page.getByRole('button',{name:'1行で書く 名前・会員番号など',exact:true}).click()
    await page.getByLabel('質問文',{exact:true}).fill('お問い合わせ')
    await page.getByRole('button',{name:'保存して配る',exact:true}).click()
    const dialog=page.getByRole('dialog',{name:'保存しました。アカウントに配りますか？'})
    await dialog.waitFor()
    assert.equal(await dialog.getByText('対象アカウント数',{exact:true}).count(),0)
    assert.equal(await dialog.getByText('環境',{exact:true}).count(),0)
    await dialog.getByText('選んだ 0 アカウント',{exact:true}).waitFor()
    await shot(page,'7cd0783d',width)
  }catch(error){ if(page){console.log((await page.locator("main").innerText().catch(()=>page.locator("body").innerText())).slice(-5000));await shot(page,"failed-hq-saved-distribution-summary",width)} throw error }finally{await page?.close();await browser.close()}
})
