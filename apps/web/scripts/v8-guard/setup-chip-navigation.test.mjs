import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'

const baseUrl = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
const output = process.env.V8_GUARD_ARTIFACT_DIR
const accountId = 'visual-qa-account'

test('どの画面の札からもはじめの設定へ移り、一時停止した同じ手順から再開できる', { timeout: 120000 }, async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const scenario of ['normal', 'paused', 'done', 'dismissed']) {
      const cases = scenario === 'normal' ? [['/tags', 1440], ['/friends', 1152], ['/settings', 1440]] : [['/tags', 1440], ['/friends', 1152]]
      for (const [route, width] of cases) {
        let reads = 0
        let guide = { phase: scenario === 'paused' ? 'paused' : 'idle', stepKey: scenario === 'paused' ? 'attributes' : null, procedureIndex: scenario === 'paused' ? 2 : 1 }
        const saves = []
        let progressResponse
        const prepared = { newPage: async options => {
          const page = await browser.newPage(options)
          await page.addInitScript(({ accountId, guide }) => {
            localStorage.setItem(`lh:v8:guide-engine:${accountId}:visual-qa-owner`, JSON.stringify(guide))
            window.__setupChipAppeared = sessionStorage.getItem('qa-setup-chip-appeared') === 'true'
            document.addEventListener('DOMContentLoaded', () => {
              const check = () => {
                if ([...document.querySelectorAll('[data-setup-chip]')].some(node => node.getClientRects().length > 0)) {
                  window.__setupChipAppeared = true
                  sessionStorage.setItem('qa-setup-chip-appeared', 'true')
                }
              }
              new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true, attributes: true })
              check()
            }, { once: true })
          }, { accountId, guide })
          await stubApi(page, async (method, path) => {
            const response = await mockFetch(method, path)
            const url = new URL(path, baseUrl)
            if (method !== 'GET') return response
            const data = JSON.parse(response.body)
            if (url.pathname === '/api/dashboard/style') data.data = { ...data.data, style: 'standard', styleSelected: true }
            if (url.pathname === '/api/getting-started') {
              reads += 1
              data.data.dismissed = scenario === 'dismissed'
              if (scenario === 'done') { data.data.steps = data.data.steps.map(step => ({ ...step, state: 'done' })); data.data.allDone = true }
            }
            return { ...response, body: JSON.stringify(data) }
          })
          await page.route('**/api/getting-started/guide?**', async apiRoute => {
            const method = apiRoute.request().method()
            const headers = { 'access-control-allow-origin': new URL(baseUrl).origin, 'access-control-allow-credentials': 'true', 'access-control-allow-methods': 'GET,PUT,OPTIONS', 'access-control-allow-headers': 'content-type,x-csrf-token,x-line-account-id' }
            if (method === 'OPTIONS') return apiRoute.fulfill({ status: 204, headers })
            if (method === 'PUT') { guide = apiRoute.request().postDataJSON(); saves.push(guide) }
            return apiRoute.fulfill({ status: 200, headers, json: { success: true, data: guide } })
          })
          progressResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/getting-started' && response.request().method() === 'GET')
          return page
        } }
        const page = await openPage(prepared, { baseUrl, route, width, height: 900, settleMs: 0, requireSuccess: true })
        try {
          await progressResponse
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
          const chip = page.locator('[data-setup-chip="open"]').filter({ visible: true })
          if (scenario === 'done' || scenario === 'dismissed') {
            // 実際の進捗表を描き終えてから元の一覧へ戻す。0だけを早く見て合格にしない。
            await page.goto(new URL('/getting-started', baseUrl).toString(), { waitUntil: 'domcontentloaded' })
            await page.getByRole('table', { name: 'はじめの設定の順路' }).waitFor()
            const progress = (await page.getByRole('note').last().innerText()).replaceAll(' ', '')
            // つながっている「LINEアカウントをつなぐ」は並びから外れ、残りの4段だけを数える。
            assert.ok(progress.includes(scenario === 'done' ? '4/4' : '0/4'), `${scenario}: 取得した標準の4段を描画する ${progress}`)
            await page.getByRole('link', { name: route === '/tags' ? 'タグ' : '友だち', exact: true }).filter({ visible: true }).click()
            await page.waitForURL(url => url.pathname.replace(/\/$/, '') === route)
            await page.getByRole('heading', { name: route === '/tags' ? 'タグ' : '友だち', exact: true }).first().waitFor()
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
            assert.ok(reads > 0, `${scenario}: 実際の進捗応答を読む`)
            assert.equal(await page.locator('[data-setup-chip]').filter({ visible: true }).count(), 0, scenario)
            assert.equal(await page.evaluate(() => window.__setupChipAppeared), false, `${scenario}: 準備完了から一覧へ戻る間も札を出さない`)
            continue
          }
          await chip.waitFor({ state: 'visible' })
          assert.equal(reads, 1, '共有ガイドの初回取得は1回')
          if (scenario === 'normal') {
            const next = route === '/tags' ? '/friends' : '/tags'
            await page.getByRole('link', { name: next === '/tags' ? 'タグ' : '友だち', exact: true }).filter({ visible: true }).click()
            await page.waitForURL(url => url.pathname.replace(/\/$/, '') === next)
            await page.getByRole('heading', { name: next === '/tags' ? 'タグ' : '友だち', exact: true }).first().waitFor()
            await chip.waitFor({ state: 'visible' })
            assert.equal(reads, 1, '札だけの画面間は取得済みの進捗を使い、再取得しない')
          }
          assert.equal(await chip.getAttribute('href'), '/getting-started')
          const count = (await chip.innerText()).match(/\d+\/\d+/)?.[0]
          assert.ok(count, '札に取得した進捗を表示する')
          await chip.click()
          await page.waitForURL(url => url.pathname.replace(/\/$/, '') === '/getting-started')
          await page.getByRole('table', { name: 'はじめの設定の順路' }).waitFor()
          assert.equal(reads, 1, 'はじめの設定でも取得済みの値を共有し、重複取得しない')
          assert.ok((await page.getByRole('note').last().innerText()).replaceAll(' ', '').includes(count), '同じ進捗をはじめの設定にも表示する')
          if (output) { mkdirSync(output, { recursive: true }); await page.screenshot({ path: join(output, `setup-${scenario}-${route.slice(1)}-${width}.png`) }) }
          if (scenario === 'paused') {
            await page.getByRole('button', { name: 'ガイドを再開', exact: true }).click()
            await page.waitForURL(url => url.pathname.replace(/\/$/, '') === '/tags')
            await page.locator('[data-guide-note], [data-guide-balloon]').first().waitFor()
            assert.ok(saves.some(saved => saved.phase === 'active' && saved.stepKey === 'attributes' && saved.procedureIndex === 2), '停止した段と手順を保持して再開する')
          }
        } finally { await page.close() }
      }
    }
  } finally { await browser.close() }
})
