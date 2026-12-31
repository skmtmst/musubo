import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {connectGuardBrowser} from './browser-session.mjs'
const root=fileURLToPath(new URL('../../',import.meta.url))
const require=createRequire(new URL('../../package.json',import.meta.url))
const viteRequire=createRequire(require.resolve('vitest/package.json'))
const {build}=createRequire(viteRequire.resolve('vite'))('esbuild')
const sheets=new Map()
const compiled=await build({
 stdin:{contents:`import React from 'react';import {MobileFrame} from './src/components/templates/mobile-frame';import {renderToStaticMarkup} from 'react-dom/server';import {CouponTable} from './src/v8/coupons/list';import {DeliveryOverview} from './src/v8/restaurant/delivery/orders';import {PageHeading} from './src/components/templates/page-frame';import Button from './src/components/shared/button';import EntitySelect from './src/components/shared/entity-select';import deliveryStyles from './src/v8/restaurant/delivery/delivery.module.css';
 const noop=()=>{};const item={id:'coupon',name:'初回来店のクーポン',category:'coupon',messageType:'coupon',messageContent:JSON.stringify({title:'初回来店',couponType:'discount',discountType:'percent',discountValue:10}),publishedVersion:1,publishedAt:'2026-12-01',createdAt:'2026-12-01',updatedAt:'2026-12-01'};
 export const phonePending=renderToStaticMarkup(<MobileFrame title="musubo" tabs={[]} tabsPending><p>読み込んでいます</p></MobileFrame>);
 export const phoneReady=renderToStaticMarkup(<MobileFrame title="musubo" tabs={['今日','トーク','対応','その他'].map((label,i)=>({href:'/m/'+i,label,icon:null}))}><p>読み込んでいます</p></MobileFrame>);
 export const html=renderToStaticMarkup(<><div data-page-template="restaurant"><PageHeading title="デリバリー受注" actions={<div className={deliveryStyles.headActions}><span>30秒ごとに自動更新・最終 12:00</span><EntitySelect aria-label="店舗" value="a" onChange={noop} options={[{value:"a",label:"THE SHED"}]}/><Button>品切れ一括設定</Button><Button>受付をまとめて止める</Button></div>}/><DeliveryOverview data={null} canManage={true} busyService={null} onStopService={noop} onResumeService={noop}/></div><div data-page-template="list"><CouponTable items={[item]} canMutate={true} onEdit={noop} onDelete={noop} reload={noop} scopeKey="a"/></div></>);`,resolveDir:root,loader:'tsx'},
 define:{'process.env.NEXT_PUBLIC_API_URL':JSON.stringify('http://localhost:9')},
 tsconfig:root+'/tsconfig.json',bundle:true,write:false,platform:'node',format:'cjs',packages:'external',jsx:'automatic',
 plugins:[{name:'component-fixture',setup(b){
  b.onResolve({filter:/^@line-crm\/shared$/},()=>({path:fileURLToPath(new URL('../../../../packages/shared/src/index.ts',import.meta.url))}))
  b.onResolve({filter:/account-context$/},()=>({path:'account',namespace:'fixture'}))
  b.onLoad({filter:/^account$/,namespace:'fixture'},()=>({contents:'export const useAccount=()=>({selectedAccountId:"a",accounts:[],loading:false});export const useOptionalAccount=useAccount;export const AccountProvider=({children})=>children;',loader:'js'}))
  b.onResolve({filter:/^next\/navigation$/},()=>({path:'navigation',namespace:'fixture'}))
  b.onLoad({filter:/^navigation$/,namespace:'fixture'},()=>({contents:'export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/coupons";export const useRouter=()=>({replace(){},push(){}})',loader:'js'}))
  b.onLoad({filter:/v8\/coupons\/list\.tsx$/},args=>({contents:readFileSync(args.path,'utf8')+'\nexport {CouponTable}',loader:'tsx'}))
  b.onLoad({filter:/\.module\.css$/},args=>{
   const raw=readFileSync(args.path,'utf8')
   const prefix='m'+sheets.size+'_'
   const names=Object.fromEntries([...raw.matchAll(/\.([A-Za-z][\w-]*)/g)].map(m=>[m[1],prefix+m[1]]))
   const globals=[]
   let css=raw.replace(/:global\(([^()]*)\)/g,(_,selector)=>{globals.push(selector);return 'GLOBALSELECTOR'+(globals.length-1)})
   css=css.replace(/\.([A-Za-z][\w-]*)/g,(_,name)=>'.'+names[name]).replace(/GLOBALSELECTOR(\d+)/g,(_,index)=>globals[Number(index)])
   sheets.set(args.path,css)
   return {contents:`export default ${JSON.stringify(names)}`,loader:'js'}
  })
  b.onLoad({filter:/\.css$/},()=>({contents:'',loader:'js'}))
 }}]
})
const module={exports:{}}
new Function('require','module','exports',compiled.outputFiles[0].text)(require,module,module.exports)
const deliveryClass=[...sheets.entries()].find(([path])=>path.endsWith('/delivery/delivery.module.css'))[1].match(/\.(m\d+_serviceTop)/)[1]
const css=readFileSync(root+'/src/app/globals.css','utf8')+[...sheets.values()].join('\n')
test('飲食店の操作とクーポン一覧は対象幅に収まる',async()=>{
 const browser=await connectGuardBrowser()
 try{
  const page=await browser.newPage()
  for(const width of [1024,1152,1440]){
   await page.setViewportSize({width,height:1000})
   await page.setContent(`<style>${css}body{margin:0;font-family:system-ui,sans-serif}[data-page-template='list']{margin-left:${width>=1440?220:0}px}.fixture{margin-left:256px;padding:32px;container-type:inline-size;container-name:v8-page}</style><div data-theme="v8" class="fixture">${module.exports.html}</div>`)
   await page.evaluate(()=>{document.documentElement.dataset.theme='v8'})
   const scan=()=>page.evaluate(()=>{
    const boxes=[...document.querySelectorAll('button,table')].filter(e=>e.getBoundingClientRect().width).map(e=>e.getBoundingClientRect())
    const table=document.querySelector('table');const menu=table?.querySelector('td:last-child button');const outside=menu && menu.getBoundingClientRect().right>table.getBoundingClientRect().right;
    return boxes.filter(r=>r.right>innerWidth||r.left<0).length + (outside?1:0)
   })
   assert.equal(await scan(),0,`width=${width}`)
   const heads=await page.locator('table th').evaluateAll(nodes=>nodes.filter(n=>n.getBoundingClientRect().width>0).map(n=>n.textContent.trim()))
   for(const name of ['クーポン名','タイプ','使える期間','配った数','使われた数','状態'])assert.ok(heads.includes(name),`width=${width} ${name}`)
   await page.screenshot({path:root+`/../../node_modules/.cache/pg/layout-${width}.png`,fullPage:true})
   const tops=await page.locator('.'+deliveryClass+' button').evaluateAll(nodes=>nodes.map(n=>Math.round(n.getBoundingClientRect().top)))
   assert.equal(new Set(tops).size,1)
   await page.addStyleTag({content:'table{min-width:2000px!important}'})
   assert.ok(await scan()>0)
  }
 }finally{await browser.close()}
})

test('電話のタブは確定待ちから高さを保つ',async()=>{
 const browser=await connectGuardBrowser()
 try{
  const page=await browser.newPage()
  for(const width of [390,430]){
   await page.setViewportSize({width,height:844})
   const boxes=[]
   for(const state of ['phonePending','phoneReady']){
    await page.setContent(`<style>${css}body{margin:0;font-family:system-ui,sans-serif}</style>${module.exports[state]}`)
    await page.evaluate(()=>{document.documentElement.dataset.theme='v8'})
    const nav=page.getByRole('navigation',{name:'電話のメニュー'})
    boxes.push(await nav.boundingBox())
    assert.equal(await nav.getByRole('link').count(),state==='phonePending'?0:4)
   }
   assert.deepEqual(boxes[0],boxes[1])
   assert.ok(boxes[0].height>0)
  }
 }finally{await browser.close()}
})
