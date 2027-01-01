import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { mockFetch } from './mock-local.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
for(const width of [1152,1440]) test(`統括の配信0件でもフォルダの作成操作を保つ ${width}`,async()=>{
  const browser=await connectGuardBrowser();let page
  try{
    page=await openFriendsHq(browser,'/hq/broadcasts',width,async(method,path)=>{
      const r=await mockFetch(method,path)
      if(method==='GET' && path.split('?')[0]==='/api/hq/broadcasts')r.body=JSON.stringify({success:true,data:[]})
      return r
    })
    await page.getByRole('link',{name:'最初の一括配信を作る'}).waitFor()
    const create=width>=1440
      ? page.locator('aside[aria-label="フォルダ"] a[href="/hq/broadcasts/new"]')
      : page.locator('[data-template-region="toolbar"] a[href="/hq/broadcasts/new"]')
    assert.equal(await create.isVisible(),true,'0件でも一覧上部の作成操作を保つ')
    await shot(page,'6a30d6ba',width)
  }finally{await page?.close();await browser.close()}
})
