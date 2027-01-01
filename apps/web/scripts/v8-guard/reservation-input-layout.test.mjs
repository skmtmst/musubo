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
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import ReservationAllergySelect from './src/components/shared/reservation-allergy-select';
import {BookingGap} from './src/components/shared/booking-presentation';
import Dialog from './src/components/shared/dialog';
function Fixture(){const [values,setValues]=useState([]),[saved,setSaved]=useState(null);return <main>
<Dialog open title="予約を変更" onCancel={()=>{}} onConfirm={()=>setSaved(values)} confirmLabel="保存する"><div id="allergy-stack" style={{display:"flex",flexDirection:"column",gap:12}}><ReservationAllergySelect role="staff" values={values} onChange={setValues}/><div id="next-field">次の欄</div></div></Dialog><output>{JSON.stringify(saved)}</output>
<div id="gap-area" style={{position:'relative',width:27.7,height:50}}><BookingGap minutes={30} style={{left:0,width:'100%'}}/></div>
</main>}
createRoot(document.getElementById('root')).render(<Fixture/>);
` },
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
for (const width of [1152,1440]) test(`保存が一押しで完了し、狭い空き時間を隠す ${width}`, async () => {
 const browser = await connectGuardBrowser(); const page=await browser.newPage();
 try {
 await page.setViewportSize({width,height:1000});
 await page.setContent(`<html data-theme="v8"><style>${css}</style><div id="root"></div></html>`);
 await page.addScriptTag({content:compiled.outputFiles[0].text});
 const input=page.getByRole('combobox',{name:'アレルギー'});
 const spacing=()=>page.locator('#allergy-stack').evaluate(e=>{const field=e.querySelector('[role="combobox"]').closest('[data-choice-field]')||e.querySelector('[role="combobox"]').parentElement;return {paragraphs:e.querySelectorAll('p').length,height:e.getBoundingClientRect().height,next:e.querySelector('#next-field').getBoundingClientRect().top,fieldBottom:field.getBoundingClientRect().bottom}});
 const initial=await spacing(); assert.equal(initial.paragraphs,0,'打つ前は余分な説明の段がない');
 await input.fill('キウイ');
 const save=page.getByRole('button',{name:'保存する',exact:true});
 await page.waitForTimeout(100); const before=await save.boundingBox();
 if (process.env.FIX4_SHOTS) await page.screenshot({path:process.env.FIX4_SHOTS+`/allergy-${width}.png`});
 await page.mouse.move(before.x+before.width/2,before.y+before.height/2);
 await page.mouse.down(); await page.mouse.up();
 assert.match(await page.locator('output').textContent(),/キウイ/,'入力途中でも一押しで保存');
 await page.waitForTimeout(100); const after=await save.boundingBox(); assert.ok(Math.abs(after.y-before.y)<1,JSON.stringify({before,after}));
 if (process.env.FIX4_SHOTS) await page.screenshot({path:process.env.FIX4_SHOTS+`/allergy-saved-${width}.png`});
 await input.fill('ごま');
 await input.press('Enter');
 await page.waitForTimeout(100);
 const added=await spacing(); assert.equal(added.paragraphs,0,'追加した後は説明の空白を残さない');
 assert.ok(Math.abs((added.next-added.fieldBottom)-(initial.next-initial.fieldBottom))<1,'打つ前と追加後で次の欄までのすき間が同じ');
 await page.getByRole('dialog').evaluate(e=>e.remove());
 const gap=page.locator('#gap-area');
 const visible=()=>gap.evaluate(e=>{const label=e.querySelector('span');const range=document.createRange();range.selectNodeContents(label);const r=range.getBoundingClientRect();return {text:r.width,box:label.getBoundingClientRect().width,visible:getComputedStyle(label.querySelector('span')||label).visibility}});
 if (process.env.FIX4_SHOTS) await page.screenshot({path:process.env.FIX4_SHOTS+`/gap-${width}.png`});
 const narrow=await visible(); assert.equal(narrow.visible,'hidden','余白を含めて入らない空き時間は出さない');
 await gap.evaluate(e=>e.style.width='100px');await page.waitForTimeout(100);
 assert.notEqual((await visible()).visible,'hidden');
 } finally {await page.close();await browser.close()}
})
