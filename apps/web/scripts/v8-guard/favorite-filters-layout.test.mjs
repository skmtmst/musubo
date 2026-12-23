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
import {PageFrame}from'./src/components/templates/page-frame';
import ListToolbar from'./src/components/shared/list-toolbar';
import {favoriteFilterChoices}from'./src/components/shared/favorite-filters-menu';
import PageSizeSelect from'./src/components/shared/page-size-select';
function Fixture(){const[state,setState]=React.useState('all');return <PageFrame kind="list" standalone><div style={{padding:24,width:globalThis.kind==='inbox'?360:'100%'}}><ListToolbar singleRow={globalThis.kind==='single'} layout={globalThis.kind==='inbox'?'stacked':'band'} search={{label:'記録を探す',placeholder:'記録を探す',value:'',onChange:()=>{},width:globalThis.kind==='inbox'?240:280}} favoriteFilters={{groups:[favoriteFilterChoices({id:'state',label:'結果',value:state,defaultValue:'all',onChange:setState,options:[{value:'all',label:'すべて',count:9666},{value:'failed',label:'失敗',count:0}]})]}} trailing={<PageSizeSelect value={20} onChange={()=>{}} label={null}/>}/></div></PageFrame>}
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


for(const kind of ['band','single','inbox'])test(`${kind}: 状態条件は検索の右の1つのメニューで選び、件数と選択印を保つ`,async()=>{
 const browser=await connectGuardBrowser();
 try{const page=await browser.newPage({reducedMotion:'reduce'});
 for(const width of [1152,1440]){
  await page.setViewportSize({width,height:900});await page.setContent(`<html data-theme="v8"><style>${css}body{margin:0}#root{margin-left:200px;padding:24px}</style><div id="root"></div></html>`);
  await page.evaluate(kind=>{globalThis.kind=kind},kind);await page.addScriptTag({content:compiled.outputFiles[0].text});
  const button=page.getByRole('button',{name:'よく使う絞り込み',exact:true});await button.waitFor();
  assert.equal(await button.count(),1);assert.equal(await button.evaluate(e=>Boolean(e.closest('[data-toolbar-trailing]'))),true);
  const search=await page.getByRole('searchbox',{name:'記録を探す'}).boundingBox(),trigger=await button.boundingBox();
  assert.ok(trigger.y>search.y+search.height-1||trigger.x>=search.x+search.width-1,'検索の左へ飛び出さない');
  await button.click();const all=page.getByRole('menuitem',{name:'すべて 9,666'});await all.waitFor();
  const count=await all.locator('[data-menu-count]').boundingBox(),label=await all.boundingBox();assert.ok(count.x+count.width<=label.x+label.width);assert.ok(count.x>label.x+label.width/2);
  await page.getByRole('menuitem',{name:'失敗 0'}).click();const active=page.getByRole('button',{name:'よく使う絞り込み：失敗',exact:true});assert.equal(await active.getAttribute('data-filter-active'),'true');assert.equal(await page.getByRole('menu').count(),0);
  await active.click();await page.getByRole('menuitem',{name:'すべて 9,666'}).click();assert.equal(await page.getByRole('button',{name:'よく使う絞り込み',exact:true}).getAttribute('data-filter-active'),null);
 }
 await page.close();}finally{await browser.close()}
});
