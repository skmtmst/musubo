import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { compileTextButtonFixture, textButtonFixtureHtml } from './text-button-fixture.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('@playwright/test')
const historyEntry = `import React from 'react';import {createRoot} from 'react-dom/client';
import HistoryTable from './src/v8/mileage/history-table';
const item={id:'entry',primaryFriendId:'f',occurredAt:'2026-12-31T00:00:00Z',amount:100,reason:'来店',balanceAfter:100,mode:'manual',executedByStaffName:'担当',entryType:'grant',status:'available',source:'manual'};
createRoot(document.getElementById('root')).render(<main style={{marginLeft:240,padding:24}}><HistoryTable items={[item]} readonly={false} menuId={null} setMenuId={()=>{}} openPending={()=>{}} viewName={()=>'見本のお客さま'} /></main>);`
test('マイルの履歴の見出しと行の境界が一致する', async () => {
 const {script,css}=await compileTextButtonFixture(historyEntry)
 const browser=await chromium.launch({headless:true})
 try {
  const page=await browser.newPage()
  for(const width of [1152,1440]) {
   await page.setViewportSize({width,height:900})
   await page.setContent(textButtonFixtureHtml(css).replace('main{max-width:1100px;margin:auto;padding:24px}', 'main{margin:0}'))
   await page.addScriptTag({content:script})
   await page.locator('tbody td').first().waitFor()
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const columns=await page.evaluate(()=>[...document.querySelectorAll('thead th')].map((head,i)=>{const a=head.getBoundingClientRect(),b=document.querySelectorAll('tbody td')[i].getBoundingClientRect();return {left:Math.abs(a.left-b.left),right:Math.abs(a.right-b.right)}}))
   if(process.env.SMALL_SHOTS){await mkdir(process.env.SMALL_SHOTS,{recursive:true});await page.screenshot({path:process.env.SMALL_SHOTS+'/mileage-'+width+'.png',fullPage:true})}
   for(const col of columns) assert.ok(col.left<2&&col.right<2,JSON.stringify({width,columns}))
  }
 }finally{await browser.close()}
})
