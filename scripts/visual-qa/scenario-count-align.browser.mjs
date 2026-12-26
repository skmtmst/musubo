/** 登録0人と登録ありの行を、列の先頭へそろえる実ブラウザの回帰試験。 */
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {chromium} from '@playwright/test'
import {stubApi} from '../../apps/web/scripts/v8-guard/speed-budget.mjs'
import {mockFetch} from '../../apps/web/scripts/v8-guard/mock-local.mjs'
const [base='http://127.0.0.1:18989',out,mode='after']=process.argv.slice(2)
assert.ok(['localhost','127.0.0.1'].includes(new URL(base).hostname));if(out)mkdirSync(out,{recursive:true})
let browser;const results=[]
try{browser=await chromium.launch();for(const width of [1440,1152]){
 const page=await browser.newPage({viewport:{width,height:800},reducedMotion:'reduce'})
 try{await page.addInitScript(()=>{sessionStorage.setItem('lh_auth_selection_cleared','1');sessionStorage.setItem('lh_visual_qa_capture','1');localStorage.setItem('lh_selected_account','visual-qa-account')})
 await stubApi(page,async(method,path)=>{const r=await mockFetch(method,path);if(new URL(path,base).pathname==='/api/scenarios'){const data=JSON.parse(r.body);if(data.data.items?.length>1){data.data.items[1].subscriberCount=0;data.data.items[1].completedCount=0;}r.body=JSON.stringify(data)}return r})
 await page.goto(base+'/scenarios',{timeout:120000});await page.getByText('登録した 0 人',{exact:true}).first().waitFor();const later=page.getByRole('button',{name:'あとで',exact:true});if(await later.isVisible().catch(()=>false))await later.click();await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(800)
 const rows=await page.locator('tbody tr').evaluateAll(rows=>rows.flatMap(row=>{const text=[...row.querySelectorAll('span')].find(el=>/^登録した [\d,]+ 人/.test(el.textContent??''));if(!text)return[];const cell=text.closest('td');const main=cell.firstElementChild;const second=text.parentElement;const bar=second.querySelector('[role="progressbar"]');return[{text:text.textContent,first:main.getBoundingClientRect().left,second:(bar??text).getBoundingClientRect().left,hasBar:Boolean(bar)}]}))
 assert.ok(rows.some(row=>row.text==='登録した 0 人')&&rows.some(row=>row.hasBar))
 if(out)await page.screenshot({path:join(out,`${width}-scenario-${mode}.png`)})
 results.push({width,rows});console.log(JSON.stringify(results.at(-1)))
 if(mode!=='before')for(const row of rows)assert.ok(Math.abs(row.first-row.second)<=1,`${width} ${row.text}: 左端 ${row.first} / ${row.second}`)
 }finally{await page.close()}
}}catch(e){console.error(e);process.exitCode=1}finally{if(out)writeFileSync(join(out,`scenario-results-${mode}.json`),JSON.stringify(results,null,2));await browser?.close()}
