/*
 * #678 LINE通知画面の実ブラウザ検査。再実行できる形で残す。
 *
 *   pnpm --filter web build            # apps/web/out を作る
 *   node apps/web/src/app/line-notifications/line-notifications-browser-behavior.mjs
 *
 * 実物のChromeで、実物のCSSと実物のReactを動かして次を確かめる。
 *   1. 375px級で、編集画面の主要操作が画面の外へ出ず、保存帯がページ末尾に置かれること（寸法検査）
 *   2. 保存中に足した入力が、古い応答で端末の控えごと消えないこと（競合1）
 *   3. 保存通信中はアカウント切替が止まり、A店の画面と端末控えが壊れないこと
 *   4. 保存中でない未保存状態でアカウント切替すると確認が出て、キャンセルで残る／破棄で切り替わること
 *   5. 運用者一覧の名前リンクから編集画面を開き、戻っても一覧とタブが使えること
 *
 * なお、アカウント切替時に古い保存応答を弾く内部ロジック自体は
 * line-notifications-n678-contract.test.tsx で確定的に固定している。
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { chromium } from '@playwright/test'

let lastPage

const outDir = join(process.cwd(), 'apps/web/out')
if (!existsSync(outDir)) {
  throw new Error('apps/web/out がありません。先に pnpm --filter web build を実行してください。')
}

function contentType(path) {
  return ({
    '.css': 'text/css',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
    '.woff2': 'font/woff2',
  })[extname(path)] ?? 'application/octet-stream'
}

const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)
  const relative = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^\//, '')
  const plain = join(outDir, relative || 'index.html')
  const candidates = extname(plain) ? [plain] : [`${plain}.html`, join(plain, 'index.html')]
  const file = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
  if (!file) {
    response.writeHead(404)
    response.end('not found')
    return
  }
  response.writeHead(200, { 'content-type': contentType(file) })
  createReadStream(file).pipe(response)
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
if (!address || typeof address === 'string') throw new Error('テスト用サーバのポートを取得できません')
const baseUrl = `http://127.0.0.1:${address.port}`

const accounts = [
  { id: 'account-a', channelId: 'channel-a', name: 'A店', displayName: 'A店', isActive: true, country: 'JP', role: null, displayOrder: 0 },
  { id: 'account-b', channelId: 'channel-b', name: 'B店', displayName: 'B店', isActive: true, country: 'JP', role: null, displayOrder: 1 },
]

// ECイベントの正名。worker の event_type・定義の source_event_type と同じ値。
const EVENT_TYPE = 'ec.order.confirmed'

const ACCOUNT_LOAD_PATHS = new Set([
  '/api/line-notifications/operator-rules',
  '/api/ec-commerce/settings',
  '/api/ec-commerce/overview',
  '/api/line-notifications/customer-definitions',
  '/api/line-notifications/metrics',
  '/api/line-notifications/send-counts',
])

function notificationSetting(accountId) {
  return {
    eventType: EVENT_TYPE,
    label: '注文受付',
    isEnabled: true,
    title: `${accountId === 'account-b' ? 'B店' : 'A店'}の注文受付`,
    introText: `${accountId === 'account-b' ? 'B店' : 'A店'}の本文`,
    outroText: '結びの文章',
    category: 'order',
    buttonLabel: '注文を見る',
    buttonUrl: '',
    imageUrl: '',
    displayOrder: 0,
    fixedFields: ['注文番号', '商品名'],
    fixedPreview: '',
    updatedAt: '2026-09-01T00:00:00.000Z',
  }
}

function customerDefinition(accountId) {
  return {
    id: `definition-${accountId}`,
    lineAccountId: accountId,
    name: '注文受付',
    category: 'order',
    sourceEventType: EVENT_TYPE,
    status: 'published',
    version: 4,
    currentVersionNumber: 3,
    draft: {
      title: `${accountId === 'account-b' ? 'B店' : 'A店'}の注文受付`,
      introText: `${accountId === 'account-b' ? 'B店' : 'A店'}の本文`,
      outroText: '結びの文章',
      buttonLabel: '注文を見る',
      buttonUrl: '',
      imageUrl: '',
      fixedFields: ['注文番号', '商品名'],
    },
    updatedAt: '2026-09-01T00:00:00.000Z',
  }
}

function operatorRule(id) {
  return {
    id,
    lineAccountId: 'account-a',
    name: '新しい予約が入りました',
    eventType: 'reservation.created',
    conditions: {
      threshold: 'one',
      importance: 'normal',
      recipientIds: ['staff-1'],
      recipientLabel: '1人',
      schedule: 'anytime',
      scheduleLabel: 'いつでも',
      dedupeMinutes: 10,
      onlyAvailable: false,
    },
    channels: ['dashboard', 'line'],
    status: 'published',
    recipientCount: 1,
    occurredToday: 0,
    version: 1,
    updatedAt: '2026-09-01T00:00:00.000Z',
  }
}

async function openHarness(browser) {
  const state = { draftSaves: [], saveDelayMs: 0, holdSave: null, holdAccountLoad: {}, operatorItems: [] }
  const context = await browser.newContext()
  await context.addInitScript(() => {
    localStorage.setItem('lh_selected_account', 'account-a')
    sessionStorage.setItem('lh_auth_selection_cleared', '1')
  })
  const page = await context.newPage()
  lastPage = page
  page.on('pageerror', (error) => console.error('browser page error:', error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') console.error('browser console:', message.text())
  })
  await page.route('**/admin/version', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ version: '0.24.0', worker_hash: 'test', admin_hash: 'test', liff_hash: 'test' }),
  }))
  await page.route('**/admin/manifest', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ latest: '0.24.0', releases: [] }),
  }))
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const accountId = url.searchParams.get('lineAccountId') ?? 'account-a'
    const json = (body, status = 200) => route.fulfill({
      status, contentType: 'application/json', body: JSON.stringify(body),
    })
    /*
     * 競合3（B選択直後・Bのloadが完了する前）の再現に使う。settings/overview/
     * operator-rules/customer-definitions/metrics のいずれも、この account
     * 向けの応答をここで足止めできる——Bへ切り替えた直後、Bの一覧がまだ
     * 何も出ていない「読み込み中」のうちに、旧Aの応答を通す窓を作る。
     */
    const holdForAccount = state.holdAccountLoad[accountId]
    if (holdForAccount && ACCOUNT_LOAD_PATHS.has(path)) await holdForAccount

    if (path === '/api/auth/session') {
      return json({ success: true, data: { name: 'owner利用者', role: 'owner', permissionKeys: [] }, csrfToken: 'test-csrf' })
    }
    if (path === '/api/staff/me') {
      return json({ success: true, data: { id: 'staff-me', name: 'owner利用者', role: 'owner', permissions: [], viewPermissions: [] } })
    }
    if (path === '/api/line-accounts') return json({ success: true, data: accounts })
    const entryAccount = /^\/api\/line-accounts\/([^/]+)\/follower-import$/.exec(path)
    if (request.method() === 'GET' && entryAccount && url.searchParams.get('entry') === '1') {
      return accounts.some(account => account.id === decodeURIComponent(entryAccount[1]))
        ? json({ success: true, data: { destination: 'dashboard', canResume: false } })
        : json({ success: false, code: 'LINE_ACCOUNT_NOT_FOUND' }, 404)
    }
    if (path === '/api/dashboard/style') return json({ success: true, data: { style: 'standard', styleSelected: true } })
    if (path === '/api/settings/features') {
      return json({ success: true, data: { features: {}, sidebarOrder: null, sidebarItemOrder: null, parentChildMode: false, specializedFeatureKeys: [], version: 1 } })
    }
    if (path === '/api/line-notifications/operator-rules') {
      return json({ success: true, data: { items: state.operatorItems, summary: { total: 7, published: 7, stopped: 0, missingRecipients: 0, recipients: 3, acceptedToday: 0, excludedToday: 0 } } })
    }
    /*
     * NOTIFY-04 の行き先。一覧の名前は ?id= 付きで開き直すので、
     * idでの読み直しと宛先プレビューも実形で返す。
     */
    if (path === '/api/line-notifications/operator-rules/recipients-preview') {
      return json({ success: true, data: { items: [{ id: 'staff-1', name: '店長 一郎', channels: { dashboard: true, line: true, email: false } }] } })
    }
    if (path.startsWith('/api/line-notifications/operator-rules/')) {
      const rule = state.operatorItems.find((item) => path === `/api/line-notifications/operator-rules/${encodeURIComponent(item.id)}`)
      return rule ? json({ success: true, data: rule }) : json({ success: false, error: 'not found' }, 404)
    }
    if (path === '/api/ec-commerce/settings') return json({ success: true, data: [notificationSetting(accountId)] })
    if (path === '/api/ec-commerce/overview') {
      return json({ success: true, data: { last24h: 3, failed: 0, byType: [{ eventType: EVENT_TYPE, label: '注文受付', count: 3 }] } })
    }
    if (path === '/api/line-notifications/customer-definitions') {
      return json({ success: true, data: [customerDefinition(accountId)] })
    }
    if (path === '/api/line-notifications/metrics') return json({ success: true, data: { items: [] } })
    /*
     * この枝で足した送信件数の口（今日・過去30日）の見本。
     * 無いと画面側が undefined のまま .map して落ちる。
     */
    if (path === '/api/line-notifications/send-counts') {
      return json({
        success: true,
        data: {
          sentToday: 3,
          sentLast30d: 12,
          byEventType: [{ eventType: EVENT_TYPE, today: 3, last30d: 12 }],
          period: { today: '2026-09-01', from30d: '2026-08-03', to: '2026-09-01' },
        },
      })
    }
    if (/\/customer-definitions\/[^/]+\/draft$/.test(path) && request.method() === 'PATCH') {
      const body = request.postDataJSON()
      state.draftSaves.push(body?.draft?.introText ?? null)
      // 保存を握る。試験の側で「返す時刻」を決められるようにする。
      if (state.holdSave) await state.holdSave
      if (state.saveDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.saveDelayMs))
      return json({ success: true, data: { ...customerDefinition(body?.lineAccountId ?? 'account-a'), version: 5, draft: body?.draft ?? {} } })
    }
    return json({ success: true, data: [] })
  })
  return { context, page, state }
}

async function openEditor(page) {
  await page.goto(`${baseUrl}/line-notifications`)
  await openCurrentEditor(page)
}

async function openCurrentEditor(page) {
  const editRow = page.getByRole('button', { name: '内容を編集' })
  await editRow.first().waitFor({ timeout: 15_000 })
  await editRow.first().click()
  await page.getByRole('textbox', { name: 'ご案内文', exact: true }).waitFor({ timeout: 15_000 })
}

const introBox = (page) => page.getByRole('textbox', { name: 'ご案内文', exact: true })
const draftKey = (accountId) => `line-notifications:draft:v1:${accountId}:${EVENT_TYPE}`

async function switchAccount(page, accountId) {
  const account = accounts.find((item) => item.id === accountId)
  assert.ok(account, '切り替えるアカウントを用意している')
  await page.getByRole('button', { name: 'アカウントを切り替える', exact: true }).click()
  await page.getByRole('menu', { name: 'LINEアカウントの切り替え', exact: true })
    .getByRole('menuitemradio', { name: account.name, exact: true }).click()
}

const browser = await chromium.launch({ headless: true })
try {
  {
    /*
     * 1. 375px級の寸法検査。
     * 主要操作のボタンが1つでも画面の右端を越えたら、その幅では押せない。
     */
    const { context, page } = await openHarness(browser)
    await openEditor(page)
    await introBox(page).fill('寸法検査用の下書き')
    const widths = [375, 390, 768, 1440, 1920]
    for (const width of widths) {
      await page.setViewportSize({ width, height: 812 })
      await page.waitForTimeout(150)
      const measured = await page.evaluate(() => {
        const editor = document.querySelector('[data-design-node="Q55bb"]')
        const footer = document.querySelector('[data-template-region="footer"]')
        const bar = footer.querySelector('[data-shared-part="sticky-bar"]')
        const actions = footer.querySelector('[data-sticky-actions]')
        const footerStyle = getComputedStyle(footer)
        const barStyle = getComputedStyle(bar)
        const prev = footer.previousElementSibling
        const footerRect = footer.getBoundingClientRect()
        const prevRect = prev ? prev.getBoundingClientRect() : null
        const buttons = [...editor.querySelectorAll('[data-dialog-actions] button, [data-sticky-actions] button')].map((button) => {
          const rect = button.getBoundingClientRect()
          const style = getComputedStyle(button)
          const probe = document.createElement('span')
          probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;left:-9999px;'
          // `style.font` は font-variant-numeric などが入ると空文字になり、本文の書体で
          // 測ってしまう（ボタンの余白が戻った 2026-10-02 に、収まっている文字を誤検知）。
          // 書体の値は1つずつ写す。
          probe.style.fontFamily = style.fontFamily
          probe.style.fontSize = style.fontSize
          probe.style.fontWeight = style.fontWeight
          probe.style.fontStyle = style.fontStyle
          probe.style.fontVariantNumeric = style.fontVariantNumeric
          probe.style.letterSpacing = style.letterSpacing
          probe.textContent = button.textContent
          document.body.appendChild(probe)
          const needs = probe.getBoundingClientRect().width
            + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
            + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
          probe.remove()
          const overflows = button.scrollWidth > button.clientWidth
          return { text: button.textContent.trim(), right: rect.right, width: rect.width, needs, overflows }
        })
        return {
          viewport: window.innerWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          actionsWidth: actions.getBoundingClientRect().width,
          footerHeight: footerRect.height,
          footerPosition: footerStyle.position,
          barPosition: barStyle.position,
          footerAtEnd: editor.lastElementChild === footer,
          footerBelowBody: prevRect !== null && footerRect.top >= prevRect.bottom - 1,
          rows: new Set(buttons.map((button) => Math.round(button.right - button.width))).size,
          rightmost: Math.max(...buttons.map((button) => button.right)),
          squeezed: buttons.filter((button) => button.overflows || button.needs > button.width + 1).map((button) => button.text),
        }
      })
      const saveButton = page.locator('[data-template-region="footer"]').getByRole('button', { name: '下書きを保存する', exact: true })
      await saveButton.scrollIntoViewIfNeeded()
      const saveButtonClickable = await saveButton.evaluate((button) => {
        const rect = button.getBoundingClientRect()
        if (button.disabled || rect.width <= 0 || rect.height <= 0) return false
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        return Boolean(hit && (hit === button || button.contains(hit)))
      })
      console.log(`  ${width}px 操作列 ${Math.round(measured.actionsWidth)}px / 右端 ${Math.round(measured.rightmost)}px / フッタ ${Math.round(measured.footerHeight)}px / 配置 ${measured.footerPosition}`)
      assert.ok(measured.rightmost <= width + 1, `${width}px で主要操作が画面の外へ出ている（右端 ${Math.round(measured.rightmost)}px）`)
      assert.deepEqual(measured.squeezed, [], `${width}px でボタンの文字が枠に収まっていない`)
      assert.ok(measured.documentScrollWidth <= width + 1, `${width}px でページが横スクロールする`)
      assert.equal(measured.footerPosition, 'static', `${width}px で保存帯がページ末尾の通常配置になっていない`)
      assert.equal(measured.barPosition, 'static', `${width}px で保存帯の内側がページ末尾の通常配置になっていない`)
      assert.equal(measured.footerAtEnd, true, `${width}px で保存帯が編集欄の末尾に置かれていない`)
      assert.equal(measured.footerBelowBody, true, `${width}px で保存帯が本文と重なっている`)
      assert.equal(saveButtonClickable, true, `${width}px で末尾の保存ボタンが押せる状態になっていない`)
    }
    await context.close()
    console.log('375px 寸法検査: PASS')
  }

  {
    /*
     * 2. 競合1: 保存中の追加入力。
     * 保存を押したあとに書き足し、その後で古い保存応答を返す。
     * 端末の控えが消えず、再読込でも書き足した分が残ることを見る。
     */
    const { context, page, state } = await openHarness(browser)
    await openEditor(page)
    const intro = introBox(page)
    await intro.fill('保存を押した時点の本文')
    await page.waitForTimeout(100)

    let releaseSave = () => {}
    state.holdSave = new Promise((resolve) => { releaseSave = resolve })
    await page.getByRole('button', { name: '下書きを保存する', exact: true }).click()
    await page.waitForFunction(() => document.body.innerText.includes('未保存の変更があります'))

    // 保存の応答を止めたまま書き足す。
    await intro.fill('保存を押した時点の本文＋あとから足した一文')
    await page.waitForTimeout(100)
    releaseSave()
    await page.waitForTimeout(800)

    assert.deepEqual(state.draftSaves, ['保存を押した時点の本文'], '保存APIへ送ったのは押した時点の文面')
    const stored = await page.evaluate((key) => localStorage.getItem(key), draftKey('account-a'))
    assert.ok(stored, '保存中に足した入力の控えが端末から消えている')
    assert.ok(JSON.parse(stored).introText.includes('あとから足した一文'), '控えが古い文面へ戻っている')
    assert.ok(
      await page.getByText('未保存の変更があります').count() > 0,
      '書き足した分が未保存のままなのに、保存済みと表示している',
    )

    // 再読込しても書き足した分が残る。
    await page.reload()
    await page.getByRole('button', { name: '内容を編集' }).first().waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: '内容を編集' }).first().click()
    await introBox(page).waitFor()
    assert.equal(
      await introBox(page).inputValue(),
      '保存を押した時点の本文＋あとから足した一文',
      '再読込で、保存中に足した入力が消えている',
    )
    await context.close()
    console.log('競合1（保存中の追加入力）: PASS')
  }

  {
    /*
     * 3. 保存通信中のアカウント切替抑止。
     * 未保存ガード（useUnsavedGuard）により保存通信中はアカウント切替が止まり、
     * A店の編集画面と端末控えが壊れないことを確かめる。
     */
    const { context, page, state } = await openHarness(browser)
    await openEditor(page)
    await introBox(page).fill('Aで保存を押した時点の本文')
    await page.waitForTimeout(100)

    let releaseSave = () => {}
    state.holdSave = new Promise((resolve) => { releaseSave = resolve })
    await page.getByRole('button', { name: '下書きを保存する', exact: true }).click()
    await page.waitForFunction(() => document.body.innerText.includes('未保存の変更があります'))

    await switchAccount(page, 'account-b')
    await page.waitForTimeout(300)

    assert.equal(
      await page.evaluate(() => localStorage.getItem('lh_selected_account')),
      'account-a',
      '保存通信中なのにアカウントが切り替わっている',
    )
    assert.equal(
      await introBox(page).inputValue(),
      'Aで保存を押した時点の本文',
      '保存通信中のアカウント切替試行で編集中の文面が消えている',
    )
    const duringSave = await page.evaluate((key) => localStorage.getItem(key), draftKey('account-a'))
    assert.ok(duringSave, '保存通信中のアカウント切替試行で端末控えが消えている')
    assert.equal(JSON.parse(duringSave).introText, 'Aで保存を押した時点の本文')

    await introBox(page).fill('Aで保存中に書き足した本文')
    await page.waitForTimeout(100)
    releaseSave()
    await page.waitForTimeout(800)

    const stored = await page.evaluate((key) => localStorage.getItem(key), draftKey('account-a'))
    assert.ok(stored, '保存応答のあとに書き足した控えが消えている')
    assert.equal(JSON.parse(stored).introText, 'Aで保存中に書き足した本文', '控えが古い文面へ戻っている')
    assert.equal(await introBox(page).inputValue(), 'Aで保存中に書き足した本文', '画面の文面が古い応答で戻っている')
    assert.ok(
      await page.getByText('未保存の変更があります').count() > 0,
      '書き足した分が未保存のままなのに、保存済みと表示している',
    )
    await context.close()
    console.log('保存通信中のアカウント切替抑止: PASS')
  }

  {
    /*
     * 4. 未保存状態（保存中でない）でのアカウント切替確認。
     * 離脱確認ダイアログが開き、キャンセルでA店の画面と控えが残ること、
     * 破棄を選ぶとB店へ切り替わりA店の控えが消えることを確かめる。
     */
    const { context, page } = await openHarness(browser)
    await openEditor(page)
    await introBox(page).fill('Aで編集中の未保存本文')
    await page.waitForTimeout(100)

    await switchAccount(page, 'account-b')
    const leaveDialog = page.getByRole('dialog', { name: '保存していない変更があります' })
    await leaveDialog.waitFor({ timeout: 10_000 })

    // キャンセルでA店に留まり、入力と控えが残る。
    await leaveDialog.getByRole('button', { name: '編集を続ける', exact: true }).click()
    await leaveDialog.waitFor({ state: 'hidden', timeout: 10_000 })
    assert.equal(await page.evaluate(() => localStorage.getItem('lh_selected_account')), 'account-a')
    assert.equal(await introBox(page).inputValue(), 'Aで編集中の未保存本文')
    const kept = await page.evaluate((key) => localStorage.getItem(key), draftKey('account-a'))
    assert.ok(kept && JSON.parse(kept).introText === 'Aで編集中の未保存本文', 'キャンセル後にA店の控えが消えている')

    // 破棄を選ぶとB店へ切り替わり、A店の未保存控えは消える。
    await switchAccount(page, 'account-b')
    await leaveDialog.waitFor({ timeout: 10_000 })
    await leaveDialog.getByRole('button', { name: '保存せずに移る', exact: true }).click()
    await leaveDialog.waitFor({ state: 'hidden', timeout: 10_000 })

    await openCurrentEditor(page)
    await page.waitForFunction(() => {
      const box = document.querySelector('#customer-notification-intro')
      return Boolean(box) && box.value === 'B店の本文'
    }, undefined, { timeout: 15_000 })
    assert.equal(await page.evaluate(() => localStorage.getItem('lh_selected_account')), 'account-b')
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), draftKey('account-a')),
      null,
      '破棄して切り替えたあとにA店の未保存控えが残っている',
    )
    await context.close()
    console.log('未保存状態のアカウント切替確認（残る・破棄）: PASS')
  }

  {
    /*
     * 5. NOTIFY-04: 運用者一覧の名前から編集画面へ戻る。
     *
     * 監査で「名前を押しても動かない」が挙がった。名前は
     * /line-notifications/operator/new?id=<id> への実リンクなので、
     * 実ブラウザで押して URL が進むこと、戻っても一覧と他タブが
     * そのまま使えることを確かめる。id に空白を含めるのは、
     * encodeURIComponent が外れると別の通知を開いてしまうため。
     */
    const { context, page, state } = await openHarness(browser)
    state.operatorItems = [operatorRule('rule-abc 123')]
    await page.goto(`${baseUrl}/line-notifications?tab=operator`)
    const nameLink = page.getByRole('link', { name: '新しい予約が入りました' })
    await nameLink.waitFor({ timeout: 15_000 })
    await nameLink.click()
    await page.waitForFunction(() => location.pathname === '/line-notifications/operator/new', undefined, { timeout: 15_000 })
    assert.equal(new URL(page.url()).searchParams.get('id'), 'rule-abc 123')
    // 開き直した編集画面は、保存ずみのお知らせを読み直して名前まで戻す。
    await page.waitForFunction(() => {
      const input = document.querySelector('#operator-name')
      return Boolean(input) && input.value === '新しい予約が入りました'
    }, undefined, { timeout: 15_000 })

    // 一覧へ戻っても名前のリンクと他タブはそのまま動く。
    await page.goBack()
    await nameLink.waitFor({ timeout: 15_000 })
    // タブは #708 で role="tab" へ変わった（nav>button ではなく tablist/tab）。
    await page.getByRole('tab', { name: /顧客へのお知らせ/ }).first().click()
    const customerRow = page.getByRole('row').filter({ hasText: '注文が確定したとき' })
    await customerRow.getByRole('button', { name: /の内容を編集$/ }).waitFor({ timeout: 15_000 })
    await context.close()
    console.log('NOTIFY-04（一覧の名前から編集画面へ戻る）: PASS')
  }

  console.log('line notifications browser behavior: PASS')
} catch (error) {
  console.error('browser current URL:', lastPage.url())
  console.error('browser body:', (await lastPage.locator('body').innerText()).slice(0, 4000))
  throw error
} finally {
  await browser.close()
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
}
