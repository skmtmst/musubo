import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { connectGuardBrowser } from './browser-session.mjs'

const webRoot = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(new URL('../../package.json', import.meta.url))
const requireFromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(requireFromVitest.resolve('vite'))('esbuild')

const moduleCss = new Map()
const scoped = (file, name) => `${basename(file).replace(/\.module\.css$/, '').replace(/[^\w-]/g, '_')}__${name}`
const compiled = await build({
  stdin: {
    contents: `import {createElement} from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; import Button from './src/components/shared/button'; export const markup = renderToStaticMarkup(createElement(Button, {variant: 'primary', lockedReason: '予約情報を読み込んでいます。確認が終わるまでお待ちください。'}, '予約を入れる'))`,
    resolveDir: webRoot,
    loader: 'tsx',
  },
  tsconfig: `${webRoot}/tsconfig.json`,
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  define: { 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1"' },
  plugins: [{
    name: 'primary-button-fixture',
    setup(build) {
      build.onResolve({ filter: /^@line-crm\/shared$/ }, () => ({ path: fileURLToPath(new URL('../../../../packages/shared/src/index.ts', import.meta.url)) }))
      build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'next-navigation-stub', namespace: 'stub' }))
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const useRouter=()=>({push(){},replace(){},prefetch(){},back(){}});export const usePathname=()=>"/";export const useSearchParams=()=>new URLSearchParams();', loader: 'js' }))
      build.onLoad({ filter: /\.module\.css$/ }, args => {
        const css = readFileSync(args.path, 'utf8')
        moduleCss.set(args.path, css.replace(/:global\(([^)]+)\)/g, '$1').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => `.${scoped(args.path, name)}`))
        const names = Object.fromEntries([...css.matchAll(/\.([A-Za-z][\w-]*)/g)].map(match => [match[1], scoped(args.path, match[1])]))
        return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
      })
    },
  }],
})
const fixtureModule = { exports: {} }
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, fixtureModule, fixtureModule.exports)
const globals = readFileSync(new URL('../../src/app/globals.css', import.meta.url), 'utf8').replace('@theme {', ':root {')
const html = `<!doctype html><html data-theme="v8"><head><style>${globals}${[...moduleCss.values()].join('\n')}body{margin:0;padding:24px;background:var(--color-board-tint)}</style></head><body>${fixtureModule.exports.markup}</body></html>`

test('主ボタンが待機状態から押せる状態へ切り替わるとき、緑の地に濃い灰色の文字にならない', async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 400 } })
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.setContent(html)
      const readStyle = () => page.evaluate(() => {
        const button = document.querySelector('button[data-shared-button]')
        const cs = getComputedStyle(button)
        return {
          locked: button.hasAttribute('data-permission-locked'),
          backgroundColor: cs.backgroundColor,
          backgroundImage: cs.backgroundImage,
          color: cs.color,
        }
      })
      const locked = await readStyle()
      assert.equal(locked.locked, true)
      assert.equal(locked.backgroundImage, 'none', `width=${width} 待機中は緑のグラデーションを重ねない`)
      assert.equal(locked.color, 'rgb(74, 85, 101)')

      /* 待機解除直後のフレームでも背景と文字色が同時に切り替わり、濃い灰文字のまま緑地にならない。 */
      const immediate = await page.evaluate(() => {
        const button = document.querySelector('button[data-shared-button]')
        button.removeAttribute('data-permission-locked')
        button.removeAttribute('aria-disabled')
        const cs = getComputedStyle(button)
        return {
          backgroundColor: cs.backgroundColor,
          backgroundImage: cs.backgroundImage,
          color: cs.color,
        }
      })
      assert.match(immediate.backgroundImage, /linear-gradient/, `width=${width} 解除後は主ボタンの緑になる`)
      assert.equal(immediate.color, 'rgb(255, 255, 255)', `width=${width} 解除直後から白文字にする`)
      await page.close()
    }
  } finally {
    await browser.close()
  }
})
