import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { compileTextButtonFixture, textButtonFixtureHtml } from './text-button-fixture.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('@playwright/test')
const entry = `import React from 'react';import {createRoot} from 'react-dom/client';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import StickyBar from './src/components/shared/sticky-bar';
import Button from './src/components/shared/button';
import PrecheckFooter from './src/v8/account-new/precheck-footer';
import css from './src/components/broadcasts/broadcast-form-v8.module.css';
function Fixture(){return <main style={{marginLeft:240,padding:24,minHeight:900,display:"flex",flexDirection:"column",justifyContent:"flex-end",boxSizing:"border-box"}}><div className={css.root} style={{containerType:'inline-size',containerName:'broadcast-create'}}><h1>一斉配信を作る</h1><div style={{flex:1}}/>
<div id="precheck-host"><PrecheckFooter reason="回答を選んでください" onSaveAndClose={() => {}} /></div>
<StickyBar className={css.footer} status="配信名を入力してください" actions={<><Button>キャンセル</Button><Button>次へ：確認 →</Button></>}/>
<StickyBar className={css.footer} actions={<><Button>キャンセル</Button><Button>次へ：確認 →</Button></>}/>
<StickyBar className={css.footer} status={<span role="note">本文を入力してください</span>} leadAction={<Button type="button"><ArrowLeft size={16} aria-hidden />戻る</Button>} actions={<><Button variant="secondary" type="button">下書きを保存</Button><Button variant="primary" disabled>次へ：送信設定<ArrowRight size={16} aria-hidden /></Button></>}/>
<StickyBar status="下書き・未保存" leadAction={<Button type="button"><ArrowLeft size={16} aria-hidden />メッセージを作成へ戻る</Button>} actions={<><Button variant="secondary" className={css.textButton} type="button">下書きを保存する</Button><Button variant="primary"><span>配信前チェックへ</span><ArrowRight size={16} aria-hidden /></Button></>}/>
</div><button id="guide" style={{position:'fixed',right:24,bottom:24,width:128,height:112}}>ガイド</button></main>}
createRoot(document.getElementById('root')).render(<Fixture/>);`
test('配信の帯は1024以上でも戻ると操作を同じ段に保ち最大2段・横スクロールなし・ガイドと重ならない', async () => {
 const {script,css} = await compileTextButtonFixture(entry)
 const browser = await chromium.launch({headless:true})
 try {
  const page = await browser.newPage()
  for (const width of [1024,1152,1280,1440]) {
   await page.setViewportSize({width,height:900})
   await page.setContent(textButtonFixtureHtml(css).replace('main{max-width:1100px;margin:auto;padding:24px}', 'main{margin:0}'))
   await page.addScriptTag({content:script})
   await page.locator('[data-sticky-actions]').first().waitFor()
   const metrics = await page.evaluate(() => {
    const preBar = document.querySelector('#precheck-host [data-shared-part="sticky-bar"]')
    const preRect = preBar.getBoundingClientRect()
    const preLead = preBar.querySelector('[data-sticky-lead] button').getBoundingClientRect()
    const preAct = preBar.querySelector('[data-sticky-actions] button').getBoundingClientRect()
    const bars = [...document.querySelectorAll('[data-shared-part="sticky-bar"]')].filter((el) => !el.closest('#precheck-host'))
    return {
     docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
     precheck: {
      actCenter: Math.abs((preAct.left + preAct.right - preRect.left - preRect.right) / 2),
      leadCenter: Math.abs((preLead.left + preLead.right - preRect.left - preRect.right) / 2),
     },
     bars: bars.map((bar, index) => {
      const p = bar.getBoundingClientRect()
      const a = bar.querySelector('[data-sticky-actions]').getBoundingClientRect()
      const leadBtn = bar.querySelector('[data-sticky-lead] button')?.getBoundingClientRect() ?? null
      const actionBtn = bar.querySelector('[data-sticky-actions] button').getBoundingClientRect()
      const statusEl = bar.hasAttribute('data-has-status') ? bar.lastElementChild.getBoundingClientRect() : null
      const rowTops = [leadBtn?.top, actionBtn.top, statusEl?.top].filter((v) => v != null)
      const distinctRows = rowTops.reduce((rows, top) => rows.some((r) => Math.abs(r - top) <= 4) ? rows : [...rows, top], []).length
      return {
       index,
       height: p.height,
       barOverflow: bar.scrollWidth - bar.clientWidth,
       center: Math.abs((a.left + a.right - p.left - p.right) / 2),
       sameRowAsLead: leadBtn ? Math.abs(leadBtn.top - actionBtn.top) <= 2 : true,
       leadClearOfActions: leadBtn ? leadBtn.right + 12 <= a.left : true,
       distinctRows,
      }
     }),
    }
   })
   if (process.env.SMALL_SHOTS) { await mkdir(process.env.SMALL_SHOTS,{recursive:true}); await page.screenshot({path:process.env.SMALL_SHOTS+'/broadcast-'+width+'.png',fullPage:true}) }
   const overlaps=await page.evaluate(()=>{const b=document.querySelector('#guide').getBoundingClientRect();return [...document.querySelectorAll('[data-shared-part="sticky-bar"]:not(#precheck-host *) [data-sticky-actions], [data-shared-part="sticky-bar"]:not(#precheck-host *)[data-has-status] > div:last-child')].some(el=>{const a=el.getBoundingClientRect();return Math.min(a.right,b.right)>Math.max(a.left,b.left)&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)})})
   assert.equal(overlaps,false,JSON.stringify({width,overlaps}))
   assert.equal(metrics.docOverflow,0,JSON.stringify({width,metrics}))
   assert.ok(metrics.precheck.actCenter < 2,JSON.stringify({width,precheck:metrics.precheck}))
   if (width <= 1100) assert.ok(metrics.precheck.leadCenter < 2,JSON.stringify({width,precheck:metrics.precheck}))
   for (const row of metrics.bars) {
    assert.equal(row.barOverflow,0,JSON.stringify({width,row}))
    assert.equal(row.sameRowAsLead,true,JSON.stringify({width,row}))
    assert.equal(row.leadClearOfActions,true,JSON.stringify({width,row}))
    assert.ok(row.distinctRows <= 2,JSON.stringify({width,row}))
    assert.ok(row.height <= 116,JSON.stringify({width,row}))
    if (row.index < 3 || width >= 1152) assert.ok(row.center < 2,JSON.stringify({width,row}))
   }
  }
 } finally {await browser.close()}
})
