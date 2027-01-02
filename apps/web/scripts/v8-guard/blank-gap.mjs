/** 空白量の診断。測定結果を報告し、見た目の合否には使わない。 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { ROUTES, openPage } from './browser-env.mjs'
import { DEFAULT_ROUTE_TIMEOUT_MS, createDiagnosticStageError, createRouteLoadTracker, sanitizeDiagnosticUrl, waitForFontsReady } from './route-load-diagnosis.mjs'
import scanBlankGap from './blank-gap-browser.mjs'

export const GAP_ROUTES = {
  ...Object.fromEntries(Object.entries(ROUTES).filter(([name]) => name !== 'login')),
  //  で空白が報告された52画面。手元の報告ファイルには依存しない。
  ...Object.fromEntries([
    "/accounts/new",
    "/affiliates/new",
    "/analytics/reports/new",
    "/analytics/reports/new?id=report-weekly-friends",
    "/auto-replies/edit",
    "/auto-replies/edit?id=ar-new&step=confirm",
    "/auto-replies/edit?id=ar-new&step=priority",
    "/auto-replies/edit?id=ar-new&step=trigger",
    "/chats",
    "/conversions/new",
    "/conversions/new?name=商品を買った",
    "/form-submissions/edit?id=form-1",
    "/form-submissions/edit?id=form-1&tab=after",
    "/inflow-links/common/publish?id=rule-shop",
    "/inflow-links/common/rules?view=edit&id=rule-autumn&step=message",
    "/friends/migrations",
    "/hq/billing",
    "/hq/broadcasts/detail",
    "/inflow-links/detail?id=er-1",
    "/mileage/earning-rules/new",
    "/mileage/rewards/edit",
    "/nen-members",
    "/reminders/new",
    "/restaurant-test/dashboard",
    "/restaurant-test/google?tab=posts&view=new&kind=offer",
    "/restaurant-test/google?tab=reviews&view=draft&id=rv-2",
    "/restaurant-test/inventory?tab=closures",
    "/restaurant-test/reservations",
    "/restaurant-test/stores/new",
    "/rich-menus/edit?id=rmg-1&step=publish",
    "/rich-menus/edit?id=rmg-1&step=targeting",
    "/rich-menus/new",
    "/rich-menus/new?id=rmg-draft&step=buttons",
    "/scenarios",
    "/scenarios/detail?id=scenario-0",
    "/scenarios/detail?id=scenario-0-paused",
    "/scenarios/first-step?id=scenario-0",
    "/tags/edit?id=tag-ec-customer",
    "/tags/searches/edit?id=ss-1",
    "/templates/carousel?visual=1",
    "/templates/detail?id=template-1",
    "/templates/edit",
    "/templates/edit?id=template-80",
    "/coupons/edit?visual=1",
    "/templates/edit?kind=research&visual=1",
    "/templates/edit?kind=rich_message&visual=1",
    "/webhooks/new",
    "/webinars/edit?id=webinar-1&pane=comments",
    "/webinars/edit?id=webinar-1&pane=cta",
    "/webinars/edit?id=webinar-1&pane=review",
    "/webinars/edit?id=webinar-1&pane=video",
    "/webinars/edit?id=webinar-scheduled&pane=video"
].map(route => [route, route])),
}

/** Keep all observations, including declared/excluded regions, for diagnosis only. */
export function whitespaceReport(result) {
  return { mode: 'diagnostic', ...result }
}

export async function measureGapRoute(browser, baseUrl, route, width, { timeoutMs = DEFAULT_ROUTE_TIMEOUT_MS, side = 'head' } = {}) {
  let page
  const tracker = createRouteLoadTracker({ baseUrl, route, width, side })
  try {
    tracker.setStage('ページの初期読み込み (openPage / page.goto)')
    page = await openPage(browser, {
      baseUrl,
      route,
      width,
      theme: 'v8',
      stable: true,
      settleMs: 0,
      gotoTimeout: timeoutMs,
      onPageCreated: created => tracker.attach(created),
      onOpenError: failedPage => tracker.captureScreenState(failedPage),
      onPageError: e => tracker.recordPageError(e),
    })
    tracker.setStage('画面枠の表示待ち (waitForSelector: main)')
    await page.waitForSelector('main', { timeout: timeoutMs })
    tracker.setStage('本文の見出し・入力欄・数値の表示待ち (waitForFunction: main h1,main h2,main input,main [data-kpi-number])')
    await page.waitForFunction(() => document.querySelectorAll('main h1,main h2,main input,main [data-kpi-number]').length > 0, null, { timeout: timeoutMs })
    tracker.setStage('通信の完了待ち (waitForLoadState: networkidle)')
    await page.waitForLoadState('networkidle', { timeout: timeoutMs })
    tracker.setStage('フォントの読み込み待ち (document.fonts.ready)')
    await waitForFontsReady(page, timeoutMs)
    tracker.setStage('画面到達とエラー境界の確認')
    if (new URL(page.url()).pathname !== new URL(route, baseUrl).pathname) throw createDiagnosticStageError('RouteMismatchError')
    if (!(await page.locator('main').count())) throw createDiagnosticStageError('ErrorBoundaryError')
    tracker.setStage('空白量の計測')
    return whitespaceReport(await page.evaluate(scanBlankGap))
  } catch (rawError) {
    throw await tracker.buildFailure(rawError, page)
  } finally {
    await page?.close()
  }
}

async function run() {
  if (process.argv.includes('--self-test')) throw new Error('空白量だけの合否は廃止しました。診断はURLを指定して実行します')
  const args = process.argv.slice(2)
  const value = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : null
  const onlyRoute = value('--route')
  const [baseUrl='http://127.0.0.1:4310',out] = args.filter((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--')))
  const selectedEntries = Object.entries(GAP_ROUTES)
    .filter(([, route], i, entries) => entries.findIndex(([, other]) => other === route) === i)
    .filter(([, route]) => !onlyRoute || route === onlyRoute)
  if (!selectedEntries.length) throw new Error('指定した画面が見張りの対象にありません')
  const browser=await chromium.launch()
  const results={}
  let bad=0
  try {
    for (const width of [1152,1440]) for (const [name,route] of selectedEntries) {
      try {
        const result = await measureGapRoute(browser, baseUrl, route, width, { side: 'head' })
        results[`${width} ${name}`]=result
        console.log(`空白の参考測定 ${width} ${sanitizeDiagnosticUrl(route)}: ${result.findings.length}件・数の帯${result.bands.length}件（合否なし）`)
      } catch(error) {bad++;results[`${width} ${name}`]=error.diagnosis?{error:error.message,diagnosis:error.diagnosis}:{error:error.message};console.error('測定失敗',width,sanitizeDiagnosticUrl(route),error.message)}
    }
  } finally {await browser.close()}
  if(out){mkdirSync(dirname(out),{recursive:true});writeFileSync(out,JSON.stringify(results,null,2))}
  console.log(`測定失敗 ${bad}件（空白量による合否なし）`)
  if(bad)process.exitCode=1
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await run()
