import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'
import { scanInheritedFont } from './inherited-font-browser.mjs'
import { DEFAULT_PATROL_TARGETS, INHERITED_FONT_STATE_TARGETS, runInheritedFontPatrol } from './inherited-font-patrol.mjs'

const ROOT = resolve(import.meta.dirname, '../../../..')

test('状態ごとに出し分ける画面（Googleビジネス接続済み等）が巡回対象に入り、許可の基準は増やさない', () => {
  const ids = new Set(INHERITED_FONT_STATE_TARGETS.map((item) => item.id))
  for (const required of [
    'google-hours-connected',
    'google-hours-connected-confirm',
    'google-hours-connected-text-editor',
    'google-hours-connected-calendar',
    'google-hours-guide-connected',
    'google-hours-guide-disconnected',
    'google-hours-guide-pending',
    'settings-google-hours-connected',
    'google-reviews-expired',
    'google-reviews-no-permission',
    'google-posts-new-instagram-connected',
    'sns-google-and-instagram-connected',
    'sns-google-expired-instagram-expired',
    'sns-google-pending',
    'sns-all-disconnected',
    'sns-instagram-unconfigured',
    'webhooks-sheets-disconnected',
    'webhooks-sheets-pending-target',
    'webhooks-sheets-expired',
    'search-console-not-configured',
    'settings-delivery-uber-connected',
    'settings-delivery-uber-expired',
    'settings-delivery-uber-disconnected',
    'restaurant-delivery-uber-connected',
    'restaurant-delivery-uber-expired',
    'settings-file-scan-external',
  ]) {
    assert.ok(ids.has(required), `状態別の巡回対象が不足: ${required}`)
  }
  const defaultIds = new Set(DEFAULT_PATROL_TARGETS.filter((item) => typeof item !== 'string').map((item) => item.id))
  for (const item of INHERITED_FONT_STATE_TARGETS) {
    assert.ok(defaultIds.has(item.id), `既定の巡回に状態対象が含まれていません: ${item.id}`)
  }
  const allowances = JSON.parse(readFileSync(join(import.meta.dirname, 'inherited-font-allowances.json'), 'utf8'))
  assert.ok(allowances.length <= 228, `許可の基準数が増えています: ${allowances.length}`)
})

test('runInheritedFontPatrol は状態差し替えで接続済み分岐と引き出し内の大きい段落を検出し、本文サイズで解消する', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html>
      <style>:root { --text-body: 13px; } .big { font-size: 14px; } .body { font-size: var(--text-body); }</style>
      <main id="app">読み込み中</main>
      <script>
        fetch('/api/demo/connection').then(r => r.json()).then(data => {
          const main = document.getElementById('app')
          if (data.status === 'connected') {
            main.innerHTML = '<div data-design-node="DEMO"><p class="' + data.cls + '">接続済みの説明文</p><div role="dialog"><p class="' + data.cls + '">引き出し内の説明文</p></div></div>'
          } else {
            main.innerHTML = '<div data-design-node="DEMO"><p class="body">未接続の説明文</p></div>'
          }
        })
      </script>`)
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const json = (body) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const broken = await runInheritedFontPatrol(baseUrl, [
      {
        id: 'demo-disconnected',
        route: '/demo',
        override: (_m, p) => (p === '/api/demo/connection' ? json({ status: 'disconnected', cls: 'body' }) : null),
      },
      {
        id: 'demo-connected-big',
        route: '/demo',
        scanDialogs: true,
        override: (_m, p) => (p === '/api/demo/connection' ? json({ status: 'connected', cls: 'big' }) : null),
      },
    ])
    assert.deepEqual(broken.errors, [])
    assert.deepEqual(
      broken.findings.map((f) => `${f.state}:${f.text}`),
      ['demo-connected-big:接続済みの説明文', 'demo-connected-big:引き出し内の説明文'],
    )

    const fixed = await runInheritedFontPatrol(baseUrl, [
      {
        id: 'demo-connected-body',
        route: '/demo',
        scanDialogs: true,
        override: (_m, p) => (p === '/api/demo/connection' ? json({ status: 'connected', cls: 'body' }) : null),
      },
    ])
    assert.deepEqual(fixed.errors, [])
    assert.deepEqual(fixed.findings, [])
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose))
  }
})

test('Googleビジネス営業時間の確認・文章入力の段落クラスは本文サイズを超えない', async () => {
  const tokensCss = readFileSync(join(ROOT, 'apps/web/src/components/shared/google-hours-tokens.css'), 'utf8')
  const hoursCss = readFileSync(join(ROOT, 'apps/web/src/v8/restaurant/google/hours.module.css'), 'utf8')
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`
      <style>
        :root { --polish-text-body: 13px; --text-body: var(--polish-text-body); --text-micro: 11px; --color-ink-secondary: #555; }
        ${tokensCss}
        ${hoursCss}
      </style>
      <main data-design-node="Nt7Z6">
        <p class="storeCaption">見本 渋谷店</p>
        <p class="confirmCaption">2026年10月12日</p>
      </main>
      <div role="dialog" data-design-node="VJKAT">
        <p class="editorIntro">変更したい内容を、そのまま入力できます。</p>
      </div>
    `)
    const findings = await page.evaluate(scanInheritedFont, { includeDialogs: true })
    assert.deepEqual(findings, [])
  } finally {
    await browser.close()
  }
})
