import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { connectGuardBrowser } from './browser-session.mjs'
import { collectShortText } from './short-text-browser.mjs'

const webRoot = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(new URL('../../package.json', import.meta.url))
const requireFromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(requireFromVitest.resolve('vite'))('esbuild')

const AGE = '12歳11か月'
const pet = {
  id: 'pet-1', name: 'こむぎ', callName: 'こむぎちゃん', gender: 'female', animalType: 'dog', breed: 'フレンチブルドッグ', birthday: '2013-12-01', ageLabel: AGE,
  weightKg: 12.4, neutered: 'yes', activityLevel: 'normal', activityLabel: 'ふつう', productName: 'ドライフード（成犬）',
  feeding: { dailyKcal: 630, dailyGrams: 175, factorLabel: '避妊・去勢済み', stageLabel: '成犬', venisonGrams: 18, venisonKcal: 80, treatName: null },
  imageUrl: null, updatedAt: '2026-09-28T10:00:00+09:00', weightUpdatedAt: '2026-09-28T10:00:00+09:00', weightStale: false,
  owner: { friendId: 'friend-1', name: 'さかもとまさと', pictureUrl: null, customerId: '10234' },
}

/* 一覧と同じ表の部品を描く。CSS Modules の名前にはファイルごとの印を付けて、別の部品の同名の型と混ざらないようにする。 */
const moduleCss = new Map()
const scoped = (file, name) => `${basename(file).replace(/\.module\.css$/, '').replace(/[^\w-]/g, '_')}__${name}`
const compiled = await build({
  stdin: { contents: `import {createElement} from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; import {PetsTable} from './src/v8/nen-pets/list'; export const table = renderToStaticMarkup(createElement(PetsTable, {items: [${JSON.stringify(pet)}], canEdit: true, onEdit() {}}))`, resolveDir: webRoot, loader: 'tsx' },
  tsconfig: `${webRoot}/tsconfig.json`, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', loader: { '.css': 'empty' },
  define: { 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1"' },
  plugins: [{ name: 'pets-table-fixture', setup(build) {
    build.onResolve({ filter: /^@line-crm\/shared$/ }, () => ({ path: fileURLToPath(new URL('../../../../packages/shared/src/index.ts', import.meta.url)) }))
    build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'next-navigation-stub', namespace: 'stub' }))
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const useRouter=()=>({push(){},replace(){},prefetch(){},back(){}});export const usePathname=()=>"/nen/pets";export const useSearchParams=()=>new URLSearchParams();', loader: 'js' }))
    build.onLoad({ filter: /\.module\.css$/ }, args => {
      const css = readFileSync(args.path, 'utf8')
      moduleCss.set(args.path, css.replace(/:global\(([^)]+)\)/g, '$1').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => `.${scoped(args.path, name)}`))
      const names = Object.fromEntries([...css.matchAll(/\.([A-Za-z][\w-]*)/g)].map(match => [match[1], scoped(args.path, match[1])]))
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
  } }],
})
const fixtureModule = { exports: {} }
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, fixtureModule, fixtureModule.exports)
const globals = readFileSync(new URL('../../src/app/globals.css', import.meta.url), 'utf8')
/* 1440 幅の白い板の中身の幅。1152 では年齢の列を畳むので測らない。 */
const html = `<style>${globals}${[...moduleCss.values()].join('\n')}body{margin:0}</style><div data-theme="v8"><main style="container: v8-page / inline-size;width:1186px;margin:0">${fixtureModule.exports.table}</main></div>`

test('ペット一覧の表で、年と月の年齢は年齢の列に1行で切れずに収まる', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 600 } })
    await page.setContent(html)
    const age = async () => (await page.evaluate(collectShortText)).find(item => item.text === AGE)
    const head = await page.getByRole('columnheader', { name: '年齢' }).boundingBox()
    assert.ok(head && head.width > 0, '年齢の列が表に出ている')
    assert.equal((await age())?.clipped, false, JSON.stringify(await age()))
    const fault = await page.addStyleTag({ content: ':root [data-theme="v8"] { --tpl-nph-col-age: 48px !important } :root { --tpl-nph-col-age: 48px !important }' })
    assert.equal((await age())?.clipped, true, '48px の列では切れることを再現する')
    await fault.evaluate(el => el.remove())
    assert.equal((await age())?.clipped, false)
  } finally { await browser.close() }
})
