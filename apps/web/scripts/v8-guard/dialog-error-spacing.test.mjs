import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { expect } from '@playwright/test'
import { connectGuardBrowser } from './browser-session.mjs'
import { compileUiStyles } from './compile-ui-styles.mjs'
import scanRowHeights from './control-row-height-browser.mjs'
import { measureControlCentering } from '../../../../scripts/visual-qa/control-centering.mjs'

const require = createRequire(import.meta.url)
const fromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(fromVitest.resolve('vite'))('esbuild')

const webRoot = fileURLToPath(new URL('../..', import.meta.url))
const sheets = new Set()
const compiled = await build({
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `
import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
import Dialog from './src/components/shared/dialog';
import {Toast} from './src/components/shared/toast';
const kind=globalThis.dialogKind;const described=['stacked','stacked-centered','stacked-guided','stacked-picker','inset','continuous'];
function Fixture(){const [failed,setFailed]=useState(!globalThis.startWithoutError);globalThis.showError=()=>setFailed(true);return kind==='toast'?<Toast item={{message:'各カードに10個押しました。'.repeat(15),fullMessage:true,tone:'success'}}/>:<Dialog open title="失敗の確認" onCancel={()=>{}} onConfirm={['footer',...described].includes(kind)?()=>{}:undefined} error={failed?'保存できませんでした':undefined} description={described.includes(kind)?'説明文':undefined} layout={['inset','continuous'].includes(kind)?kind:undefined} designLayout={kind.startsWith('stacked')?kind:undefined}>{kind==='empty'?null:kind==='photo'?<img alt="カードの写真" style={{height:240,width:135,margin:'0 auto'}} src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='135' height='240'%3E%3Crect width='135' height='240' fill='%23ddd'/%3E%3C/svg%3E"/>:kind==='table'?<table><tbody><tr><td>記録</td><td>停止</td></tr></tbody></table>:kind==='button'?<><div>配布内容</div><button>もう一度確かめる</button></>:<><div>本文</div><textarea aria-label="理由"/></>}</Dialog>}
createRoot(document.getElementById('root')).render(<Fixture/>);
  ` },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
  tsconfig: `${webRoot}/tsconfig.json`, define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1:8788"' },
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({filter:/^next\/dynamic$/},()=>({path:'dynamic',namespace:'fixture'}))
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
    b.onResolve({ filter: /^@\/contexts\/account-context$/ }, () => ({ path: 'account', namespace: 'fixture' }))
    b.onResolve({ filter: /^next\/link$|^@\/components\/shared\/list-navigation$/ }, () => ({ path: 'link', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation'
      ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){}});export const usePathname=()=>"/fixture";export const useSearchParams=()=>new URLSearchParams();'
      : args.path === 'dynamic' ? 'export default function dynamic(){return function Preview(){return null}}'
      : args.path === 'account' ? 'export const useOptionalAccount=()=>null;export const useAccount=()=>({selectedAccountId:null,selectedAccount:null});'
      : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: webRoot }))
    b.onLoad({ filter: /\.module\.css$/ }, args => {
      let css = readFileSync(args.path, 'utf8')
      const globals = []
      css = css.replace(/:global\(([^()]*)\)/g, (_, selector) => `GLOBAL_SELECTOR_${globals.push(selector) - 1}`)
      const names = Object.fromEntries([...css.matchAll(/\.([A-Za-z][\w-]*)/g)].map(m => [m[1], m[1]]))
      const prefix = `fixture_${sheets.size}_`
      for (const name of Object.keys(names)) names[name] = prefix + name
      css = css.replace(/\.([A-Za-z][\w-]*)/g, (_, name) => `.${names[name]}`)
        .replace(/GLOBAL_SELECTOR_(\d+)/g, (_, index) => globals[Number(index)])
      sheets.add(css)
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
    b.onLoad({ filter: /\.css$/ }, args => { sheets.add(readFileSync(args.path, 'utf8')); return { contents: '', loader: 'js' } })
  } }],
})
const globals = await compileUiStyles(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url)), ['fixed', 'min-w-0'])
const css = [globals, ...sheets].join('\n').replace(/:global\(([^()]*)\)/g, '$1')


test('失敗通知の間隔と入力幅、全文通知の行数を実寸で守る', async () => {
 const browser=await connectGuardBrowser(); const page=await browser.newPage();
 try { for(const width of [1024,1152,1180,1440]) for(const kind of ['footer','empty','body','stacked','toast','photo','table','button','compact']) {
  await page.setViewportSize({width,height:width===1024?768:width===1180?820:960});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setContent(`<html data-theme="v8" ${[1024,1180].includes(width)?'data-store-device="true"':''}><style>${css}*{box-sizing:border-box}body{margin:0}</style><div id="root"></div></html>`);
  await page.addScriptTag({content:`globalThis.dialogKind=${JSON.stringify(kind)};`+compiled.outputFiles[0].text});
  if(process.env.DIALOG_PHOTOS) {
   await page.waitForTimeout(100);
   mkdirSync(process.env.DIALOG_PHOTOS,{recursive:true});
   await page.screenshot({path:join(process.env.DIALOG_PHOTOS,`${kind}-${width}.png`)});
  }
  if(kind==='toast') {
   await page.locator('[data-full-message]').waitFor();
   const size=await page.locator('[data-full-message]').evaluate(el=>({height:el.clientHeight,scroll:el.scrollHeight,clamp:getComputedStyle(el).webkitLineClamp}));
   assert.ok(size.height>=size.scroll); assert.equal(size.clamp,'none');
  } else {
   await page.getByRole('alert').waitFor();
   await page.waitForTimeout(250);
   const m=await page.getByRole('dialog').evaluate(panel=>{
    const notice=panel.querySelector('[role="alert"]'), body=panel.querySelector('[data-dialog-content]'), field=panel.querySelector('textarea');
    const n=notice.getBoundingClientRect(),p=panel.getBoundingClientRect();
    const previous=notice.previousElementSibling.getBoundingClientRect();
    const footer=panel.querySelector('[data-window-actions]');
    const bottom=footer?.children.length?footer.getBoundingClientRect().top:p.bottom;
    return {left:n.left-p.left,right:p.right-n.right,top:n.top-previous.bottom,bottom:bottom-n.bottom,field:field?.getBoundingClientRect().width,body:body?.getBoundingClientRect().width};
   });
   const gap=kind==='stacked'?14:16;
   assert.equal(m.left,24);assert.equal(m.right,24);assert.equal(m.top,gap);assert.ok(m.bottom>=gap);
   if(kind==='body') assert.equal(m.field,m.body-48);
  }
 } } finally {await browser.close()}
});

test('失敗が出ても、見出し・説明・本文の位置を動かさない', async () => {
 const browser=await connectGuardBrowser(); const page=await browser.newPage();
 const positions=()=>page.getByRole('dialog').evaluate(panel=>{
  const top=panel.getBoundingClientRect().top;
  const description=document.getElementById(panel.getAttribute('aria-describedby'));
  const parts=[panel.querySelector('h1,h2,h3'),description,panel.querySelector('[data-dialog-content]'),panel.querySelector('textarea')];
  return parts.map(part=>part&&Math.round((part.getBoundingClientRect().top-top)*10)/10);
 });
 try { for(const kind of ['footer','body','stacked','stacked-centered','stacked-guided','stacked-picker','inset','continuous']) {
  await page.setViewportSize({width:1440,height:960});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setContent(`<html data-theme="v8"><style>${css}*{box-sizing:border-box}body{margin:0}</style><div id="root"></div></html>`);
  await page.addScriptTag({content:`globalThis.dialogKind=${JSON.stringify(kind)};globalThis.startWithoutError=true;`+compiled.outputFiles[0].text});
  await page.getByRole('dialog').waitFor(); await page.waitForTimeout(250);
  const before=await positions();
  assert.ok(before.every(value=>value!==undefined)&&before[0]!==null&&before[3]!==null,kind);
  await page.evaluate(()=>globalThis.showError());
  await page.getByRole('alert').waitFor(); await page.waitForTimeout(250);
  assert.deepEqual(await positions(),before,kind);
 } } finally {await browser.close()}
});
