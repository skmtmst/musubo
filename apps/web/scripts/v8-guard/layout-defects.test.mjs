import './finding-identity-cases.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync, execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { connectGuardBrowser } from './browser-session.mjs'
import { DEFAULT_ROUTE_TIMEOUT_MS, assess, assessAgainstBase, scopeFailed, DEFECT_ROUTES, measurePage, measureBaseRoute, measureRoute } from './layout-defects.mjs'
const shell = body => '<style>*{box-sizing:border-box}body{margin:0;font:16px/20px sans-serif}main{width:1000px}</style><main>'+body+'</main>'

const cases = {
  'control-overlap': '<div data-list-row style="display:flex"><button style="width:100px;height:36px">コピー</button><button style="width:36px;height:36px;margin-left:-30px">…</button></div>',
  'control-blocked': '<div data-list-row style="position:relative"><button style="width:80px;height:36px">…</button><span style="position:absolute;left:20px;top:0;width:36px;height:36px;background:#fff"></span></div>',
  wrap: '<span data-list-name style="display:block;width:50px">短い名前の折り返し</span>',
  squash: '<button style="width:24px;word-break:break-all">20件表示</button>',
  clip: '<div style="overflow:hidden;width:100px"><span style="white-space:nowrap">横にはみ出した短い文字列です</span></div>',
  overlap: '<div style="position:relative"><span style="display:inline-block;width:120px">隣と重なる文字</span><span style="margin-left:-90px">重なった隣の文字</span></div>',
}
const repairs = {
  'control-overlap': cases['control-overlap'].replace('margin-left:-30px', 'margin-left:16px'),
  'control-blocked': cases['control-blocked'].replace('left:20px', 'left:120px'),
  wrap: cases.wrap.replace('width:50px','width:300px;white-space:nowrap'),
  squash: cases.squash.replace('width:24px;word-break:break-all','width:100px;white-space:nowrap'),
  clip: cases.clip.replace('overflow:hidden;width:100px','overflow:visible;width:500px'),
  overlap: cases.overlap.replace('margin-left:-90px','margin-left:16px'),
}
test('実物の表CSS：窓内のコンテナ幅を壊すと取消が押せず、修復後は押せる', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    const css = readFileSync(new URL('../../src/components/shared/data-table.module.css', import.meta.url), 'utf8')
    const html = style => `<html data-theme="v8"><style>${style}</style><body><div style="display:flex;flex-direction:column;align-items:flex-start;width:560px"><div class="frame" data-shared-part="list-table"><table class="table"><tbody><tr><td><button>取り消す</button></td></tr></tbody></table></div></div></body></html>`
    const hit = () => page.locator('button').evaluate(el => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    await page.setContent(html(css.replace('width: 100%; min-width: 0; container-type: inline-size;', 'container-type: inline-size;')))
    assert.equal(await hit(), false, '幅の指定を外すと子の操作が隠れる')
    await page.setContent(html(css))
    assert.equal(await page.locator('.frame').evaluate(el => el.getBoundingClientRect().width), 560)
    assert.equal(await hit(), true, '実物CSSで取消の中央を押せる')
  } finally { await browser.close() }
})
test('追従バーの裏の文字と、実際に見える重なりを区別する', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1152, height: 900 } })
    const covered = '<div style="height:200px;overflow:auto"><div style="height:300px">本文の文字</div><footer style="position:sticky;bottom:0;background:white;height:40px;z-index:2">保存の操作</footer></div>'
    // 追従した帯と本文を同じ位置へ置く。
    const fixture = covered.replace('height:300px', 'height:180px;padding-top:160px')
    await page.setContent(shell(fixture))
    assert.equal((await measurePage(page)).some(f => f.kind === 'overlap'), false)
    await page.locator('footer').evaluate(el => el.style.background = 'transparent')
    assert.ok((await measurePage(page)).some(f => f.kind === 'overlap'), '透明な帯では両方の文字が見える')
    await page.setContent(shell(fixture.replace('保存の操作', cases.overlap)))
    assert.ok((await measurePage(page)).some(f => f.kind === 'overlap'), '不透明な帯の中の重なりは検出する')
  } finally { await browser.close() }
})
test('種類ごとに実物を壊し、検出・終了コード1・修復後0を確認する', async () => {
  const browser = await connectGuardBrowser()
  const dir = mkdtempSync(join(tmpdir(),'v8-defects-'))
  try {
    const page = await browser.newPage({viewport:{width:1152,height:900}})
    for (const [kind, body] of Object.entries(cases)) {
      await page.setContent(shell(body))
      const findings = await measurePage(page)
      assert.ok(findings.some(f=>f.kind===kind),kind+' を検出する')
      assert.ok(assess(findings,'/fixture',1152,[]).failures.some(f=>f.kind===kind))
      await page.setContent(shell(repairs[kind]))
      assert.deepEqual(assess(await measurePage(page),'/fixture',1152,[]).failures,[],kind+'の修復')
    }
    await page.close()
  } finally { await browser.close() }
  try {
    // CLI 自身も種類別に止まる。起動は壊れた9枚で1回、修復9枚で1回。
    const fixture = join(dir,'test.html'), manifest = join(dir,'cases.json')
    writeFileSync(manifest,JSON.stringify(Object.fromEntries(Object.entries(cases).map(([k,v])=>[k,shell(v)]))))
    const run = spawnSync(process.execPath,['apps/web/scripts/v8-guard/layout-defects.mjs','--fixtures',manifest],{encoding:'utf8',timeout:60000})
    assert.equal(run.status,1,run.stdout+run.stderr)
    for (const kind of Object.keys(cases)) {
      assert.match(run.stdout,new RegExp('崩れ 1152 /fixture/'+kind+': 新規[1-9]'))
      assert.match(run.stdout,new RegExp('  (新規|要確認) '+kind+' '))
    }
    writeFileSync(manifest,JSON.stringify(Object.fromEntries(Object.entries(repairs).map(([k,v])=>[k,shell(v)]))))
    const fixed = spawnSync(process.execPath,['apps/web/scripts/v8-guard/layout-defects.mjs','--fixtures',manifest],{encoding:'utf8',timeout:60000})
    assert.equal(fixed.status,0,fixed.stdout+fixed.stderr)
    for (const kind of Object.keys(cases)) assert.match(fixed.stdout,new RegExp('崩れ 1152 /fixture/'+kind+': 新規0'))
    writeFileSync(fixture,shell('<p>正常な一行</p>'))
    const good = spawnSync(process.execPath,['apps/web/scripts/v8-guard/layout-defects.mjs','--fixture',fixture],{encoding:'utf8',timeout:60000})
    assert.equal(good.status,0,good.stdout+good.stderr)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
test('除外を実寸で確認し、表内の文字の重なりは見逃さない', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({viewport:{width:1152,height:900}})
    await page.setContent(shell('<aside data-template-region="folders">'+cases.wrap+'</aside><nav>'+cases.squash+'</nav><div data-line-preview-part="talk">'+cases.wrap+'</div><div style="display:flex;flex-direction:column"><div role="row" style="height:60px;border:1px solid">行1</div><div role="row" style="height:60px;border:1px solid">行2</div></div>'))
    assert.deepEqual(await measurePage(page),[])
    await page.setContent(shell('<div style="background:white;height:900px"><p style="margin:0">画面いっぱいの板</p></div>'))
    assert.deepEqual(await measurePage(page),[])
    await page.setContent(shell('<div role="row">'+cases.overlap+'</div>'))
    assert.ok((await measurePage(page)).some(f=>f.kind==='overlap'))
    await page.setContent(shell('<div style="width:40px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="全文の名前">全文の名前が長い場合の省略</div>'))
    assert.equal((await measurePage(page)).some(f=>f.kind==='clip'),false)
    await page.setContent(shell('<div style="display:flex;gap:16px"><span style="width:80px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="長い名前の全文">長い名前が右の文字の裏まで続く省略</span><span>隣の名前</span></div>'))
    assert.equal((await measurePage(page)).some(f=>f.kind==='overlap'),false,'省略で隠れた文字は隣と重なっていない')
    await page.setContent(shell('<small style="display:block;width:120px">買うたびに数えます。売上を追うときに</small>'))
    assert.equal((await measurePage(page)).some(f=>f.kind==='wrap'),false,'説明文は短い名前の折り返しではない')
    await page.setContent(shell('<div style="overflow:hidden;width:100px"><span style="white-space:nowrap">省略なしで切れた長い名前を検出する</span></div>'))
    assert.ok((await measurePage(page)).some(f=>f.kind==='clip'),'隠れた重なりを除いても、省略なしの切れは検出する')
  } finally { await browser.close() }
})
test('comparison fails only new defects, including additional copies of an existing defect', () => {
  const defect = { kind: 'overlap', target: 'span', text: '本文', measure: { x: 10, y: 10 } }
  const newDefect = { ...defect, target: 'button' }
  const result = assessAgainstBase([defect, newDefect, defect], [defect])
  assert.deepEqual(result.failures, [newDefect, defect])
  assert.deepEqual(result.allowed, [])
  assert.deepEqual(result.existing, [defect])
  assert.deepEqual(result.baseFindings, [defect])
  assert.deepEqual(assessAgainstBase([defect], [defect]).failures, [])
  assert.deepEqual(assessAgainstBase(
    [{ ...defect, target: 'div:nth-of-type(2)', targetIdentity: 'div:unique' }],
    [{ ...defect, target: 'div:nth-of-type(1)', targetIdentity: 'div:unique' }],
  ).failures, [])
  assert.deepEqual(assess([defect]).failures, [defect])
  assert.deepEqual(assess([]).failures, [])
})

test('conversions guard measures the canonical points tab instead of the legacy redirect', () => {
  assert.equal(DEFECT_ROUTES.conversions, '/affiliates?tab=points')
})

test('new-only buckets: new, review and unmeasurable scopes fail; existing-only passes', () => {
  const base = { kind: 'overlap', target: 'span', text: '本文', measure: { x: 1 } }
  // 既存だけなら通る。
  const same = assessAgainstBase([{ ...base }], [{ ...base }])
  assert.deepEqual(same.failures, [])
  assert.deepEqual(same.needsReview, [])
  assert.deepEqual(same.fixed, [])
  assert.equal(scopeFailed(same), false)
  // 種類が違う新規は新規＋解消で落ちる（中身違いで件数同じ場合も同じ）。
  const other = { kind: 'clip', target: 'span', text: '本文', measure: { x: 1 } }
  const added = assessAgainstBase([other], [base])
  assert.deepEqual(added.failures, [other])
  assert.deepEqual(added.fixed, [base])
  assert.deepEqual(added.needsReview, [])
  assert.equal(scopeFailed(added), true)
  // 同じ種類の対は要確認にまとめ、本線側を添えて落とす（場所の移動か別物かは人が見る）。
  const moved = { ...base, target: 'div' }
  const review = assessAgainstBase([moved], [base])
  assert.deepEqual(review.failures, [])
  assert.equal(review.needsReview.length, 1)
  assert.deepEqual(review.needsReview[0].base, base)
  assert.equal(scopeFailed(review), true)
  // 生成ハッシュだけ違う対象は既存。
  const hashed = { ...base, target: '.button_button__ZmqfD' }
  const rebuilt = { ...base, target: '.button_button__A1b2C3' }
  const hashedResult = assessAgainstBase([hashed], [rebuilt])
  assert.deepEqual(hashedResult.failures, [])
  assert.equal(scopeFailed(hashedResult), false)
  // 測れなかった区画は通さない。
  assert.equal(scopeFailed({ failures: [], needsReview: [], error: '指定画面を開けませんでした' }), true)
  assert.equal(scopeFailed({ failures: [], needsReview: [] }), false)
  // 切り替え：0で旧来の判定（全件失敗）に戻る。
  process.env.V8_GUARD_NEW_ONLY = '0'
  try {
    assert.deepEqual(assessAgainstBase([base], [base]).failures.length, 1)
  } finally {
    delete process.env.V8_GUARD_NEW_ONLY
  }
})

test('short names fail when wrapped; paragraphs and message bodies can wrap without punctuation rules', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(shell('<p style="width:120px">再開すると、止めたところから続きを送ります</p><div style="width:120px;white-space:pre-wrap">さん、こんにちは。\n明日お待ちしています</div><span data-list-name style="display:block;width:40px">短い名前の折り返し</span>'))
    const wrapped = (await measurePage(page)).filter(f => f.kind === 'wrap')
    assert.equal(wrapped.length, 1)
    assert.match(wrapped[0].text, /短い名前/)
    await page.locator('[data-list-name]').evaluate(el => { el.style.width = '400px'; el.style.whiteSpace = 'nowrap' })
    assert.equal((await measurePage(page)).some(f => f.kind === 'wrap'), false)
  } finally { await browser.close() }
})

for (const marker of ['data-status-pill', 'data-design-node="xRvDB"']) test(`短い札の折り返しを検出し、復元すると消える ${marker}`, async () => {
  const browser = await connectGuardBrowser()
  try {
    const { default: scanLayoutDefects } = await import('./layout-defects-browser.mjs')
    const page = await browser.newPage()
    await page.setContent(shell(`<span id="badge" ${marker} style="display:inline-block;width:200px;word-break:break-all"><span>予約を受付中</span></span>`))
    assert.equal((await page.evaluate(scanLayoutDefects)).some(f => f.kind === 'wrap'), false)
    await page.locator('#badge').evaluate(el => { el.style.width = '30px' })
    assert.equal((await page.evaluate(scanLayoutDefects)).some(f => f.kind === 'wrap'), true)
    await page.locator('#badge').evaluate(el => { el.style.width = '200px' })
    assert.equal((await page.evaluate(scanLayoutDefects)).some(f => f.kind === 'wrap'), false)
  } finally { await browser.close() }
})

async function withDiagnosticServer(handler, runCase) {
  const server = createServer(handler)
  await promisify(server.listen.bind(server))(0, '127.0.0.1')
  const { port } = server.address()
  try {
    await runCase(`http://127.0.0.1:${port}`)
  } finally {
    server.closeAllConnections?.()
    await promisify(server.close.bind(server))()
  }
}

test('読み込み待ちが時間切れになった時、待機段階・未完了通信・画面状態を記録し再試行しない', async () => {
  assert.equal(DEFAULT_ROUTE_TIMEOUT_MS, 30_000)
  const browser = await connectGuardBrowser()
  try {
    const counts = { networkIdlePage: 0, hangingApi: 0, skeletonPage: 0, droppedApi: 0, gotoPage: 0, hangingAsset: 0 }
    await withDiagnosticServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/hq/broadcasts/detail' && url.searchParams.get('case') === 'networkidle') {
        counts.networkIdlePage += 1
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><html lang="ja"><body><main><h1>一括配信の詳細</h1><div data-list-state="loading" aria-busy="true">配信結果を読み込み中…</div></main><script>
          fetch('/api/hq/broadcasts/audit?token=secret-value').catch(() => {});
          fetch('/api/hq/broadcasts/run-1?id=bc-1').catch(() => {});
        </script></body></html>`)
        return
      }
      if (url.pathname === '/api/hq/broadcasts/audit') {
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false }))
        return
      }
      if (url.pathname === '/api/hq/broadcasts/run-1') {
        counts.hangingApi += 1
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return
      }
      if (url.pathname === '/hq/broadcasts/detail' && url.searchParams.get('case') === 'skeleton') {
        counts.skeletonPage += 1
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' })
        res.end(`<!doctype html><html lang="ja"><body><main><div data-page-pending="true" aria-busy="true">詳細を準備しています</div></main><script>
          fetch('/api/hq/broadcasts/pending').catch(() => {});
        </script></body></html>`)
        return
      }
      if (url.pathname === '/api/hq/broadcasts/pending') {
        counts.droppedApi += 1
        req.socket.destroy()
        return
      }
      if (url.pathname === '/hq/broadcasts/detail' && url.searchParams.get('case') === 'goto') {
        counts.gotoPage += 1
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><html lang="ja"><body><main><div data-list-state="loading">初期資産を取得中</div></main><img src="/assets/blocking.png" alt="" /></body></html>')
        return
      }
      if (url.pathname === '/assets/blocking.png') {
        counts.hangingAsset += 1
        return
      }
      res.writeHead(404)
      res.end('not found')
    }, async baseUrl => {
      await assert.rejects(
        () => measureRoute(browser, baseUrl, '/hq/broadcasts/detail?case=networkidle', 1920, { timeoutMs: 400, side: 'head' }),
        error => {
          assert.match(error.message, /例外=TimeoutError/)
          assert.match(error.message, /待機=通信の完了待ち \(waitForLoadState: networkidle\)/)
          assert.match(error.message, /未完了通信\(1件\)=GET \/api\/hq\/broadcasts\/:id /)
          assert.match(error.message, /HTTP異常\(1件\)=503 GET \/api\/hq\/broadcasts\/audit/)
          assert.doesNotMatch(error.message, /secret-value|bc-1|run-1|127\.0\.0\.1/)
          assert.match(error.message, /画面状態=path=\/hq\/broadcasts\/detail readyState=complete main=1 readyTargets=1 skeleton=1 loading=1 alert=0/)
          assert.equal(error.diagnosis.width, 1920)
          assert.equal(error.diagnosis.side, 'head')
          assert.equal(error.diagnosis.route, '/hq/broadcasts/detail')
          assert.equal(error.diagnosis.errorKind, 'TimeoutError')
          assert.equal(error.diagnosis.waitingFor, '通信の完了待ち (waitForLoadState: networkidle)')
          assert.equal(error.diagnosis.pendingRequests.length, 1)
          assert.equal(error.diagnosis.pendingRequests[0].method, 'GET')
          assert.equal(error.diagnosis.pendingRequests[0].path, '/api/hq/broadcasts/:id')
          assert.equal(error.diagnosis.httpErrors.length, 1)
          assert.equal(error.diagnosis.httpErrors[0].status, 503)
          assert.equal(error.diagnosis.httpErrors[0].path, '/api/hq/broadcasts/audit')
          assert.equal(error.diagnosis.screenState.path, '/hq/broadcasts/detail')
          assert.equal(error.diagnosis.screenState.hasMain, true)
          assert.equal(error.diagnosis.screenState.readyTargetsCount, 1)
          assert.equal(error.diagnosis.screenState.headingCount, 1)
          assert.equal(error.diagnosis.screenState.skeletonCount, 1)
          assert.equal(error.diagnosis.screenState.loadingCount, 1)
          assert.equal('headings' in error.diagnosis.screenState, false)
          assert.equal('textExcerpt' in error.diagnosis.screenState, false)
          assert.equal('markers' in error.diagnosis.screenState, false)
          return true
        },
      )
      assert.equal(counts.networkIdlePage, 1, '時間切れを再試行で隠さない')
      assert.equal(counts.hangingApi, 1, '未完了通信を再試行しない')

      await assert.rejects(
        () => measureRoute(browser, baseUrl, '/hq/broadcasts/detail?case=skeleton', 1920, { timeoutMs: 400, side: 'base' }),
        error => {
          assert.equal(error.diagnosis.side, 'base')
          assert.equal(error.diagnosis.errorKind, 'TimeoutError')
          assert.equal(error.diagnosis.waitingFor, '本文の見出し・入力欄・数値の表示待ち (waitForFunction: main h1,main h2,main input,main [data-kpi-number])')
          assert.equal(error.diagnosis.failedRequests.length, 1)
          assert.equal(error.diagnosis.failedRequests[0].path, '/api/hq/broadcasts/pending')
          assert.equal(error.diagnosis.screenState.hasMain, true)
          assert.equal(error.diagnosis.screenState.readyTargetsCount, 0)
          assert.equal(error.diagnosis.screenState.skeletonCount, 1)
          assert.equal(error.diagnosis.screenState.loadingCount, 1)
          return true
        },
      )
      assert.equal(counts.skeletonPage, 1, '本文待機失敗を再試行しない')
      assert.equal(counts.droppedApi, 1)

      await assert.rejects(
        () => measureRoute(browser, baseUrl, '/hq/broadcasts/detail?case=goto', 1920, { timeoutMs: 400, side: 'head' }),
        error => {
          assert.equal(error.diagnosis.errorKind, 'TimeoutError')
          assert.equal(error.diagnosis.waitingFor, 'ページの初期読み込み (openPage / page.goto)')
          assert.equal(error.diagnosis.pendingRequests.length, 1)
          assert.equal(error.diagnosis.pendingRequests[0].path, '/assets/:id')
          assert.equal(error.diagnosis.screenState.hasMain, true)
          assert.equal(error.diagnosis.screenState.skeletonCount, 1)
          return true
        },
      )
      assert.equal(counts.gotoPage, 1, '初期読み込み時間切れを再試行しない')
      assert.equal(counts.hangingAsset, 1)
    })
  } finally {
    await browser.close()
  }
})

const movedRoute = '/inflow-links/common/publish?id=rule-shop'
const previousPath = '/friend-add-settings/publish'
const screenHtml = '<!doctype html><html lang="ja"><body><main><h1>公開の確認</h1></main></body></html>'
/** 画面のパスごとの応答を決め、開いた画面のURLを順に残す。数字だけなら空の本文をその状態で返す。 */
async function withScreens(screens, runCase) {
  const opened = []
  await withDiagnosticServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
    opened.push(url.pathname + url.search)
    const screen = screens[url.pathname] ?? 404
    if (screen === 'hang') return
    res.writeHead(typeof screen === 'number' ? screen : 200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(typeof screen === 'number' ? 'error' : screen)
  }, baseUrl => runCase(baseUrl, opened))
}

test('統合先に今のURLが無い時だけ、問い合わせを引き継いで前のURLを測る', async () => {
  const browser = await connectGuardBrowser()
  const open = (baseUrl, route, options) => measureBaseRoute(browser, baseUrl, route, 1152, options)
  try {
    await withScreens({ [previousPath]: screenHtml }, async (baseUrl, opened) => {
      assert.ok(Array.isArray(await open(baseUrl, movedRoute)))
      assert.deepEqual(opened, [movedRoute, `${previousPath}?id=rule-shop`])
    })
    await withScreens({ '/inflow-links/common/publish': screenHtml, [previousPath]: screenHtml }, async (baseUrl, opened) => {
      await open(baseUrl, movedRoute)
      assert.deepEqual(opened, [movedRoute], '今のURLがあれば前のURLは開かない')
    })
    await withScreens({ '/inflow-links/common/publish': 500, [previousPath]: screenHtml }, async (baseUrl, opened) => {
      await assert.rejects(open(baseUrl, movedRoute), error => error.diagnosis.httpStatus === 500)
      assert.deepEqual(opened, [movedRoute], '500では前のURLへ逃げない')
    })
    await withScreens({ '/inflow-links/common/publish': 'hang', [previousPath]: screenHtml }, async (baseUrl, opened) => {
      await assert.rejects(open(baseUrl, movedRoute, { timeoutMs: 800 }), error => error.diagnosis.errorKind === 'TimeoutError')
      assert.deepEqual(opened, [movedRoute], '時間切れでは前のURLへ逃げない')
    })
    await withScreens({ [previousPath]: screenHtml }, async (baseUrl, opened) => {
      await assert.rejects(open(baseUrl, '/inflow-links/common/unknown'), error => error.diagnosis.httpStatus === 404)
      assert.deepEqual(opened, ['/inflow-links/common/unknown'], '表に無い画面は測定失敗')
    })
    await withScreens({}, async baseUrl => {
      await assert.rejects(open(baseUrl, movedRoute), error => error.diagnosis.httpStatus === 404)
    })
    await withScreens({ [previousPath]: `${screenHtml}<script>history.replaceState(null, '', '/login')</script>` }, async baseUrl => {
      await assert.rejects(open(baseUrl, movedRoute), error => error.diagnosis.errorKind === 'RouteMismatchError', '前の画面に着いたことも確かめる')
    })
  } finally { await browser.close() }
})

test('2つの見張りのCLI：前のURLとの比較は通り、確かめる側の404と統合先の500は赤のまま', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v8-moved-routes-'))
  const execFileAsync = promisify(execFile)
  const run = async (script, args, env = {}) => {
    try {
      const done = await execFileAsync(process.execPath, [`apps/web/scripts/v8-guard/${script}`, ...args], { timeout: 60_000, env: { ...process.env, ...env } })
      return { code: 0, output: done.stdout + done.stderr }
    } catch (error) { return { code: error.code, output: `${error.stdout}${error.stderr}` } }
  }
  const layout = (head, base) => run('layout-defects.mjs', [head, join(dir, 'defects.json'), '--route', movedRoute, '--compare-url', base])
  const audit = async (head, base) => {
    const result = await run('presentation-audit.mjs', [head, join(dir, 'audit'), '--compare-url', base], { PRESENTATION_ROUTES: '/inflow-links/common/publish' })
    return { ...result, rows: JSON.parse(readFileSync(join(dir, 'audit', 'presentation.json'), 'utf8')) }
  }
  try {
    await withScreens({ '/inflow-links/common/publish': screenHtml }, head => withScreens({ [previousPath]: screenHtml }, async previous => {
      const compared = await layout(head, previous)
      assert.equal(compared.code, 0, compared.output)
      const audited = await audit(head, previous)
      assert.equal(audited.code, 0, audited.output)
      assert.ok(audited.rows.every(row => row.baseError === null && Array.isArray(row.baselineFindings)), '前の画面を基準に比べている')
      await withScreens({}, async missing => {
        assert.equal((await layout(missing, previous)).code, 1, '確かめる側の404は赤')
        assert.equal((await audit(missing, previous)).code, 1, '確かめる側の404は既存の失敗として見逃さない')
      })
      await withScreens({ '/inflow-links/common/publish': 500, [previousPath]: screenHtml }, async broken => {
        assert.equal((await layout(head, broken)).code, 1, '統合先の500は赤')
        assert.match((await audit(head, broken)).rows[0].baseError, /500/)
      })
      await withScreens({ [previousPath]: `${screenHtml}<script>history.replaceState(null, '', '/inflow-links')</script>` }, async elsewhere => {
        assert.match((await audit(head, elsewhere)).rows[0].baseError, /friend-add-settings\/publish/)
      })
    }))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('CLI の測定失敗で 1920 /hq/broadcasts/detail の診断を JSON と標準エラーへ出力し終了コード1を返す', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v8-defects-diag-'))
  const outJson = join(dir, 'defects.json')
  const execFileAsync = promisify(execFile)
  let hits = 0
  try {
    await withDiagnosticServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/hq/broadcasts/detail') {
        hits += 1
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><html lang="ja"><body><main><h1>一括配信の詳細</h1><div role="alert">画面を表示できませんでした</div></main><script>fetch("/api/hq/broadcasts/summary").catch(() => {})</script></body></html>')
        return
      }
      if (url.pathname === '/api/hq/broadcasts/summary') {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false }))
        return
      }
      res.writeHead(404)
      res.end('not found')
    }, async baseUrl => {
      let failedRun = null
      try {
        await execFileAsync(
          process.execPath,
          ['apps/web/scripts/v8-guard/layout-defects.mjs', baseUrl, outJson, '--route', '/hq/broadcasts/detail'],
          { timeout: 60_000 },
        )
      } catch (error) {
        failedRun = error
      }
      assert.ok(failedRun, '測定失敗時は終了コード1で失敗する')
      assert.equal(failedRun.code, 1, failedRun.stderr)
      assert.equal(hits, 4, '4幅それぞれ1回だけ測定し再試行しない')
      assert.match(failedRun.stderr, /測定失敗 1920 \/hq\/broadcasts\/detail 例外=ErrorBoundaryError .*待機=画面到達とエラー境界の確認/)
      assert.match(failedRun.stderr, /HTTP異常\(1件\)=502 GET \/api\/hq\/broadcasts\/summary/)
      assert.match(failedRun.stderr, /画面状態=path=\/hq\/broadcasts\/detail/)
      const parsed = JSON.parse(readFileSync(outJson, 'utf8'))
      const scope = parsed['1920 /hq/broadcasts/detail']
      assert.equal(scopeFailed(scope), true)
      assert.match(scope.error, /待機=画面到達とエラー境界の確認/)
      assert.equal(scope.diagnosis.width, 1920)
      assert.equal(scope.diagnosis.route, '/hq/broadcasts/detail')
      assert.equal(scope.diagnosis.errorKind, 'ErrorBoundaryError')
      assert.equal(scope.diagnosis.httpErrors[0].status, 502)
      assert.equal(scope.diagnosis.httpErrors[0].path, '/api/hq/broadcasts/summary')
      assert.equal(scope.diagnosis.screenState.headingCount, 1)
      assert.equal(scope.diagnosis.screenState.alertCount, 1)
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('診断記録のカナリア試験：氏名・メール・電話・Bearer・token・signature・userinfo が stdout・stderr・JSON のどこにも出ない', async () => {
  const { sanitizeDiagnosticUrl } = await import('./route-load-diagnosis.mjs')
  const { measureGapRoute } = await import('./blank-gap.mjs')

  const canaries = [
    '山田花子',
    'CANARY_PERSON_NAME',
    'hanako.canary@example.test',
    '090-9876-5432',
    'CANARY_BEARER_9911',
    'CANARY_TOKEN_8822',
    'CANARY_SIGNATURE_7733',
    'canaryuser',
    'CANARY_USERINFO_6644',
  ]

  const sanitizedDirect = sanitizeDiagnosticUrl(
    'https://canaryuser:CANARY_USERINFO_6644@example.test/friends/hanako.canary@example.test/090-9876-5432?token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733&auth=Bearer%20CANARY_BEARER_9911#山田花子',
  )
  assert.equal(sanitizedDirect, '/friends/:id/:id')
  for (const canary of canaries) {
    assert.equal(sanitizedDirect.includes(canary), false, `URL正規化にカナリア値が残らない: ${canary}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'v8-canary-diag-'))
  const defectsJson = join(dir, 'defects.json')
  const gapJson = join(dir, 'gap.json')
  const execFileAsync = promisify(execFile)
  try {
    await withDiagnosticServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname.startsWith('/hq/broadcasts/detail') || url.pathname.startsWith('/friends/')) {
        const shouldHang = url.searchParams.get('hang') === '1'
        const cleanOrigin = `http://${req.headers.host}`
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><html lang="ja"><head><title>山田花子 hanako.canary@example.test</title></head><body>
          <main>
            <h1>山田花子 CANARY_PERSON_NAME</h1>
            <h2>連絡先 hanako.canary@example.test / 090-9876-5432</h2>
            <div data-list-state="CANARY_TOKEN_8822" data-target-missing="CANARY_SIGNATURE_7733" aria-busy="true">090-9876-5432 Bearer CANARY_BEARER_9911</div>
            <div role="alert">画面を表示できませんでした 山田花子 hanako.canary@example.test Bearer CANARY_BEARER_9911</div>
            <img src="http://canaryuser:CANARY_USERINFO_6644@${req.headers.host}/assets/CANARY_PERSON_NAME.png?token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733#CANARY_BEARER_9911" alt="" />
          </main>
          <script>
            const origin = ${JSON.stringify(cleanOrigin)};
            console.error('console leak 山田花子 hanako.canary@example.test 090-9876-5432 Bearer CANARY_BEARER_9911 token=CANARY_TOKEN_8822 signature=CANARY_SIGNATURE_7733 canaryuser:CANARY_USERINFO_6644');
            fetch(origin + '/api/friends/hanako.canary@example.test?token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733#CANARY_BEARER_9911').catch(() => {});
            fetch(origin + '/api/hq/broadcasts/CANARY_PERSON_NAME?phone=090-9876-5432&auth=Bearer+CANARY_BEARER_9911').catch(() => {});
            if (${JSON.stringify(shouldHang)}) {
              fetch(origin + '/api/events/CANARY_PERSON_NAME?token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733#CANARY_BEARER_9911').catch(() => {});
            }
            queueMicrotask(() => {
              throw new Error('Authorization: Bearer CANARY_BEARER_9911 / 山田花子 / hanako.canary@example.test / 090-9876-5432 / token=CANARY_TOKEN_8822 / signature=CANARY_SIGNATURE_7733 / canaryuser:CANARY_USERINFO_6644');
            });
          </script>
        </body></html>`)
        return
      }
      if (url.pathname.startsWith('/api/friends/')) {
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ detail: 'Bearer CANARY_BEARER_9911 hanako.canary@example.test' }))
        return
      }
      if (url.pathname.startsWith('/api/hq/broadcasts/') || url.pathname.startsWith('/nav-abort')) {
        req.socket.destroy()
        return
      }
      if (url.pathname.startsWith('/api/events/')) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return
      }
      res.writeHead(404)
      res.end('not found')
    }, async baseUrl => {
      const host = new URL(baseUrl).host
      const authBaseUrl = `http://canaryuser:CANARY_USERINFO_6644@${host}`
      const browser = await connectGuardBrowser()
      try {
        let directDefectsError = null
        try {
          await measureRoute(
            browser,
            authBaseUrl,
            '/friends/CANARY_PERSON_NAME?hang=1&token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733&email=hanako.canary@example.test',
            1152,
            { timeoutMs: 400, side: 'head' },
          )
        } catch (err) {
          directDefectsError = err
        }
        assert.ok(directDefectsError?.diagnosis)

        let directGapError = null
        try {
          await measureGapRoute(
            browser,
            authBaseUrl,
            '/friends/CANARY_PERSON_NAME?hang=1&token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733',
            1152,
            { timeoutMs: 400, side: 'head' },
          )
        } catch (err) {
          directGapError = err
        }
        assert.ok(directGapError?.diagnosis)

        let gotoDefectsError = null
        try {
          await measureRoute(
            browser,
            authBaseUrl,
            '/nav-abort/山田花子?token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733&email=hanako.canary@example.test&phone=090-9876-5432&auth=Bearer+CANARY_BEARER_9911',
            1152,
            { timeoutMs: 400, side: 'head' },
          )
        } catch (err) {
          gotoDefectsError = err
        }
        assert.ok(gotoDefectsError?.diagnosis)

        const directOutputs = [
          directDefectsError.message,
          JSON.stringify(directDefectsError.diagnosis),
          directGapError.message,
          JSON.stringify(directGapError.diagnosis),
          gotoDefectsError.message,
          JSON.stringify(gotoDefectsError.diagnosis),
        ].join('\n')
        for (const canary of canaries) {
          assert.equal(directOutputs.includes(canary), false, `直接診断出力にカナリア値が残らない: ${canary}`)
        }
        assert.equal(gotoDefectsError.diagnosis.errorKind, 'NavigationError')
        assert.equal(gotoDefectsError.diagnosis.route, '/:id/:id')
        assert.equal(directDefectsError.diagnosis.route, '/friends/:id')
        assert.equal(directDefectsError.diagnosis.errorKind, 'TimeoutError')
        assert.equal(directDefectsError.diagnosis.pendingRequests[0].path, '/api/events/:id')
        assert.ok(directDefectsError.diagnosis.counts.pageErrors >= 1)
        assert.ok(directDefectsError.diagnosis.counts.consoleErrors >= 1)
        assert.ok(directDefectsError.diagnosis.counts.httpErrors >= 1)
        assert.ok(directDefectsError.diagnosis.httpErrors.some(item => item.path === '/assets/:id'))
        assert.ok(directDefectsError.diagnosis.httpErrors.some(item => item.path === '/api/friends/:id'))
        assert.equal(directGapError.diagnosis.route, '/friends/:id')
        assert.equal(directGapError.diagnosis.errorKind, 'TimeoutError')
        assert.equal(directGapError.diagnosis.pendingRequests[0].path, '/api/events/:id')
      } finally {
        await browser.close()
      }

      let defectsRun = null
      try {
        await execFileAsync(
          process.execPath,
          ['apps/web/scripts/v8-guard/layout-defects.mjs', authBaseUrl, defectsJson, '--route', '/hq/broadcasts/detail'],
          { timeout: 60_000 },
        )
      } catch (err) {
        defectsRun = err
      }
      assert.ok(defectsRun, 'layout-defects CLI は失敗時に終了コード1を返す')
      assert.equal(defectsRun.code, 1)

      let gapFailedRun = null
      await withDiagnosticServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1')
        if (u.pathname === '/hq/broadcasts/detail') {
          const cleanOrigin = `http://${req.headers.host}`
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(`<!doctype html><html lang="ja"><head><title>山田花子 hanako.canary@example.test</title></head><body>
            <main><h1>山田花子 090-9876-5432</h1></main>
            <script>
              const origin = ${JSON.stringify(cleanOrigin)};
              console.error('Bearer CANARY_BEARER_9911 hanako.canary@example.test 090-9876-5432 token=CANARY_TOKEN_8822 signature=CANARY_SIGNATURE_7733');
              fetch(origin + '/api/friends/hanako.canary@example.test?token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733').catch(() => {});
              history.replaceState(null, '', '/login/CANARY_PERSON_NAME?token=CANARY_TOKEN_8822&signature=CANARY_SIGNATURE_7733&email=hanako.canary@example.test#CANARY_BEARER_9911');
              queueMicrotask(() => { throw new Error('Bearer CANARY_BEARER_9911 山田花子'); });
            </script>
          </body></html>`)
          return
        }
        if (u.pathname.startsWith('/api/friends/')) {
          res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ detail: 'CANARY_TOKEN_8822' }))
          return
        }
        res.writeHead(404)
        res.end('not found')
      }, async mismatchBaseUrl => {
        const mismatchHost = new URL(mismatchBaseUrl).host
        try {
          await execFileAsync(
            process.execPath,
            [
              'apps/web/scripts/v8-guard/blank-gap.mjs',
              `http://canaryuser:CANARY_USERINFO_6644@${mismatchHost}`,
              gapJson,
              '--route',
              '/hq/broadcasts/detail',
            ],
            { timeout: 60_000 },
          )
        } catch (err) {
          gapFailedRun = err
        }
      })
      assert.ok(gapFailedRun, 'blank-gap CLI は到達不一致時に終了コード1を返す')
      assert.equal(gapFailedRun.code, 1)

      const combinedOutputs = [
        defectsRun.stdout ?? '',
        defectsRun.stderr ?? '',
        readFileSync(defectsJson, 'utf8'),
        gapFailedRun.stdout ?? '',
        gapFailedRun.stderr ?? '',
        readFileSync(gapJson, 'utf8'),
      ].join('\n')

      for (const canary of canaries) {
        assert.equal(combinedOutputs.includes(canary), false, `CLI の stdout/stderr/JSON にカナリア値が残らない: ${canary}`)
      }

      const parsedDefects = JSON.parse(readFileSync(defectsJson, 'utf8'))
      const scope1920 = parsedDefects['1920 /hq/broadcasts/detail']
      assert.equal(scope1920.diagnosis.route, '/hq/broadcasts/detail')
      assert.equal(scope1920.diagnosis.waitingFor, '画面到達とエラー境界の確認')
      assert.ok(['PageRuntimeError', 'ErrorBoundaryError'].includes(scope1920.diagnosis.errorKind))
      assert.ok(scope1920.diagnosis.counts.httpErrors >= 1)
      assert.ok(scope1920.diagnosis.counts.consoleErrors >= 1)

      const parsedGap = JSON.parse(readFileSync(gapJson, 'utf8'))
      const gapScope1152 = parsedGap['1152 /hq/broadcasts/detail']
      assert.equal(gapScope1152.diagnosis.route, '/hq/broadcasts/detail')
      assert.equal(gapScope1152.diagnosis.errorKind, 'RouteMismatchError')
      assert.equal(gapScope1152.diagnosis.screenState.path, '/login/:id')
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
