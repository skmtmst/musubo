import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connectGuardBrowser } from './browser-session.mjs'
import { compileUiStyles } from './compile-ui-styles.mjs'

const require = createRequire(import.meta.url)
const fromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(fromVitest.resolve('vite'))('esbuild')
const webRoot = fileURLToPath(new URL('../..', import.meta.url))
const sheets = []
const compiled = await build({
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `import React from 'react';import {createRoot}from'react-dom/client';
import {SettingsPage}from'./src/components/templates/settings-page';
import {PageFrame,PageHeading}from'./src/components/templates/page-frame';
import SettingsNavigation,{SettingsBody,SettingsColumns}from'./src/components/templates/settings-navigation';
import {ListPage} from'./src/components/templates/list-page';
import HoursWorkspaceFrame from'./src/components/templates/hours-workspace-frame';
import EntitySelect from'./src/components/shared/entity-select';
import mediaStyles from'./src/v8/settings/booking-media/screen.module.css';
import navStyles from'./src/components/layout/settings-inner-nav.module.css';
const nav=<nav className={navStyles.inline} data-settings-nav="inline" aria-label="設定の中のメニュー">{Array.from({length:16},(_,i)=><a key={i} href="#" onClick={e=>e.preventDefault()}>設定項目{i}</a>)}</nav>;
const body=<div data-body><input aria-label="検索"/><button>招待する</button><table><thead><tr><th>ユーザー</th></tr></thead><tbody><tr><td>見本ユーザー</td></tr></tbody></table></div>;
const storePicker=()=><span className={mediaStyles.headActions}><EntitySelect aria-label="店舗" noun="店舗" valuePrefix="店舗：" hideSelectedMeta size="content" value="s" onChange={()=>{}} options={[{value:'s',label:globalThis.storeName}]}/></span>;
const rows=<div data-shared-part="list-table" data-body style={{height:1200}}/>;
function Fixture(){return globalThis.kind==='store'?<SettingsPage standalone title="予約サイト・グルメ媒体" navigation={nav} actions={storePicker()}>{body}</SettingsPage>:globalThis.kind==='list'?<ListPage title="一覧" heightMode="content" folders={<div>フォルダ</div>}>{rows}</ListPage>:globalThis.kind==='staff'?<PageFrame kind="settings" standalone><PageHeading title="ユーザー"/><SettingsBody><SettingsNavigation>{nav}</SettingsNavigation><SettingsColumns aside={<div>二段階認証</div>}>{body}</SettingsColumns></SettingsBody></PageFrame>:globalThis.kind==='hours'?<HoursWorkspaceFrame navigation={nav} heading={<PageHeading title="営業時間" subtitle="見本 渋谷店・日本時間"/>}>{body}</HoursWorkspaceFrame>:<SettingsPage standalone title="EC連携" navigation={nav} notice={globalThis.kind==='notice'?<div>この画面の変える操作は、オーナーか管理者だけができます。</div>:undefined} contentLayout={globalThis.kind==='ec'?'wide':undefined} layout={globalThis.kind==='notice'?'wide-nav':undefined}>{body}</SettingsPage>}
createRoot(document.getElementById('root')).render(<Fixture/>);` },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
  tsconfig: `${webRoot}/tsconfig.json`, define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1:8788"' },
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation'
      ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){}});export const usePathname=()=>"/fixture";export const useSearchParams=()=>new URLSearchParams();'
      : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: webRoot }))
    b.onLoad({ filter: /\.module\.css$/ }, args => {
      const prefix = `fixture_${sheets.length}_`
      const names = {}
      const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => {
        names[name] = prefix + name
        return `.${names[name]}`
      })
      sheets.push(css.replace(/:global\(([^()]+)\)/g, '$1'))
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
    b.onLoad({ filter: /\.css$/ }, async args => {
      sheets.push(await compileUiStyles(args.path))
      return { contents: '', loader: 'js' }
    })
  } }],
})
const css = [await compileUiStyles(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url))), ...sheets].join('\n')

async function mount(page,kind,width){
 await page.setViewportSize({width,height:900});
 await page.setContent(`<html data-theme="v8"><style>${css}body{margin:0}#root{margin-left:200px;padding:24px}table{width:100%}</style><div id="root"></div></html>`);
 await page.evaluate(kind=>{globalThis.kind=kind},kind);await page.addScriptTag({content:compiled.outputFiles[0].text});await page.locator('[data-body]').waitFor();
 if(width<1440){
  const button=page.getByRole('button',{name:'設定内の移動',exact:true});
  await button.waitFor({state:'visible'});
  // 畳んだ目次と本文の配置が、続く描画でも同じ状態になってから測る。
  await page.evaluate(()=>{globalThis.settingsLayoutSample=null});
  await page.waitForFunction(()=>{
   const nav=document.querySelector('[data-settings-collapsed="true"]');
   const trigger=nav?.querySelector('[aria-expanded="false"]');
   const body=document.querySelector('[data-body]');
   const parent=body?.parentElement;
   const value=body&&parent?JSON.stringify([body.getBoundingClientRect().y,body.getBoundingClientRect().y-parent.getBoundingClientRect().y]):null;
   const previous=globalThis.settingsLayoutSample;
   const stable=nav&&trigger&&value!==null&&value===previous?.value?previous.stable+1:0;
   globalThis.settingsLayoutSample={value,stable};
   return stable>=2;
  },undefined,{polling:'raf'});
 }
}
for(const kind of ['staff','ec','hours'])test(`${kind}: 設定目次の開閉で本文を動かさず、広幅へ戻しても高さを切らない`,async()=>{
 const browser=await connectGuardBrowser();
 try{const page=await browser.newPage({reducedMotion:'reduce'});
 for(const width of [1152,1280,1440]){await mount(page,kind,width);const button=page.getByRole('button',{name:'設定内の移動',exact:true});const body=page.locator('[data-body]');const before=await body.boundingBox();
 if(width===1440){assert.equal(await button.isVisible(),false);assert.equal(await page.getByRole('link',{name:'設定項目15',exact:true}).isVisible(),true);if(kind==='staff'){const main=await page.locator('[data-settings-main]').boundingBox(),rail=await page.locator('[data-settings-rail]').boundingBox();assert.equal(Math.round(rail.x-(main.x+main.width)),16);assert.equal(Math.round(rail.width),331);}continue;}
 await button.press('ArrowDown');await page.getByRole('dialog',{name:'設定内の移動',exact:true}).waitFor();assert.deepEqual(await body.boundingBox(),before);assert.equal(await page.locator('[popover]').evaluate(e=>e.matches(':popover-open')),true);
 await page.keyboard.press('Escape');assert.equal(await button.getAttribute('aria-expanded'),'false');assert.equal(await button.evaluate(e=>e===document.activeElement),true);
 await button.click();await page.locator('h1').click();assert.equal(await button.getAttribute('aria-expanded'),'false');
 await button.click();await page.getByRole('link',{name:'設定項目0',exact:true}).click();assert.equal(await button.getAttribute('aria-expanded'),'false');assert.deepEqual(await body.boundingBox(),before);
 await button.click();await page.setViewportSize({width:1440,height:900});await page.waitForFunction(()=>!document.querySelector('[data-settings-collapsed]'));assert.equal(await page.locator('[data-template-region="navigation"] > div').last().evaluate(e=>e.style.maxHeight),'');assert.equal(await page.getByRole('link',{name:'設定項目15',exact:true}).isVisible(),true);
 }
 await page.close();}finally{await browser.close()}
});
test('見出しの店名は板の内側に収め、長すぎる時だけ省略して全文を title に残す',async()=>{
 const browser=await connectGuardBrowser();
 try{const page=await browser.newPage({reducedMotion:'reduce'});
 for(const width of [1024,1152,1440])for(const [length,cut] of [[16,false],[34,false],[120,true]]){
  const name='店'.repeat(length);await page.evaluate(value=>{globalThis.storeName=value},name);await mount(page,'store',width);
  const found=await page.locator('[data-page-heading-actions]').evaluate(el=>{const heading=el.closest('[data-template-region="heading"]')??el.parentElement.parentElement,style=getComputedStyle(heading),box=heading.getBoundingClientRect(),field=el.querySelector('[data-choice-field]').getBoundingClientRect();
   return {over:field.right-(box.right-parseFloat(style.paddingRight)),cut:[...el.querySelectorAll('*')].some(node=>getComputedStyle(node).textOverflow==='ellipsis'&&node.scrollWidth>node.clientWidth),titles:[...el.querySelectorAll('[title]')].map(node=>node.title)}});
  assert.ok(found.over<=1,`${width}px・${length}文字: 板の内側から${found.over}px出ている`);assert.equal(found.cut,cut,`${width}px・${length}文字の省略`);assert.ok(found.titles.some(title=>title.includes(name)));
 }
 await page.close();}finally{await browser.close()}
});

for(const kind of ['notice','ec','staff'])test(`${kind}: 畳んだ目次と下の本文の間は12`,async()=>{
 const browser=await connectGuardBrowser();
 try{const page=await browser.newPage({reducedMotion:'reduce'});await mount(page,kind,1152);
 const gap=()=>page.evaluate(()=>{const button=[...document.querySelectorAll('button')].find(e=>e.textContent.includes('設定内の移動')).getBoundingClientRect();return Math.round(document.querySelector('[data-body]').getBoundingClientRect().top-button.bottom)});
 assert.equal(await gap(),12);
 }finally{await browser.close()}
});
for(const kind of ['list','ec'])test(`${kind}: 右下の案内役が出る画面は、型がいちばん下の余白を持つ`,async()=>{
 const browser=await connectGuardBrowser();
 try{const page=await browser.newPage();
 await mount(page,kind,1440);
 const measure=()=>page.evaluate(()=>{const bottom=e=>e.getBoundingClientRect().bottom;const body=document.querySelector('[data-body]'),frame=body.closest('[data-page-template]');body.style.height='1200px';const face=body.closest('[class$="_main"]')??frame;return{room:Math.round(bottom(frame)-bottom(body)),face:Math.round(bottom(frame)-bottom(face))}});
 const bare=await measure();
 await page.evaluate(()=>{const root=document.getElementById('root');root.dataset.cornerGuide='reserved';root.style.setProperty('--corner-guide-room','80px')});
 const reserved=await measure();
 assert.equal(reserved.room-bare.room,80,JSON.stringify({bare,reserved}));
 if(kind==='list'){assert.equal(reserved.face,0,'白い面の下に地の色の帯が残る');
 await page.evaluate(()=>{document.getElementById('root').dataset.cornerGuide='clear'});assert.deepEqual(await measure(),bare)}
 }finally{await browser.close()}
});
