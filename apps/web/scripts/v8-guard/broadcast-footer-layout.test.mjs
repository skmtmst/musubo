import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { compileTextButtonFixture, textButtonFixtureHtml } from './text-button-fixture.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('@playwright/test')
const entry = `import React from 'react';import {createRoot} from 'react-dom/client';
import StickyBar from './src/components/shared/sticky-bar';
import Button from './src/components/shared/button';
import css from './src/components/broadcasts/broadcast-form-v8.module.css';
function Fixture(){return <main style={{marginLeft:240,padding:24,minHeight:900,display:"flex",flexDirection:"column",justifyContent:"flex-end",boxSizing:"border-box"}}><div className={css.root} style={{containerType:'inline-size',containerName:'broadcast-create'}}><h1>一斉配信を作る</h1><StickyBar className={css.footer} status="配信名を入力してください" actions={<><Button>キャンセル</Button><Button>次へ：確認 →</Button></>}/><StickyBar className={css.footer} actions={<><Button>キャンセル</Button><Button>次へ：確認 →</Button></>}/></div><button id="guide" style={{position:'fixed',right:24,bottom:24,width:128,height:112}}>ガイド</button></main>}
createRoot(document.getElementById('root')).render(<Fixture/>);`
test('配信の帯はガイドと重ならず操作を中央に置く', async () => {
 const {script,css} = await compileTextButtonFixture(entry)
 const browser = await chromium.launch({headless:true})
 try {
  const page = await browser.newPage()
  for (const width of [1152,1280,1440]) {
   await page.setViewportSize({width,height:900})
   await page.setContent(textButtonFixtureHtml(css).replace('main{max-width:1100px;margin:auto;padding:24px}', 'main{margin:0}'))
   await page.addScriptTag({content:script})
   await page.locator('[data-sticky-actions]').first().waitFor()
   const result = await page.evaluate(() => [...document.querySelectorAll('[data-sticky-actions]')].map(el=>{const a=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect();return {center:Math.abs((a.left+a.right-p.left-p.right)/2),right:a.right}}))
   if (process.env.SMALL_SHOTS) { await mkdir(process.env.SMALL_SHOTS,{recursive:true}); await page.screenshot({path:process.env.SMALL_SHOTS+'/broadcast-'+width+'.png',fullPage:true}) }
   const overlaps=await page.evaluate(()=>{const b=document.querySelector('#guide').getBoundingClientRect();return [...document.querySelectorAll('[data-sticky-actions], [data-has-status] > div:last-child')].some(el=>{const a=el.getBoundingClientRect();return Math.min(a.right,b.right)>Math.max(a.left,b.left)&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)})})
   assert.equal(overlaps,false)
   for(const value of result) assert.ok(value.center<2,JSON.stringify({width,result}))
  }
 } finally {await browser.close()}
})
