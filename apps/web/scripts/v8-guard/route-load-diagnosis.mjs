/** 画面見張りの読み込み失敗時に、待機段階・未完了通信・画面状態の構造化情報だけを収集する。 */

export const DEFAULT_ROUTE_TIMEOUT_MS = 30_000

export const DIAGNOSTIC_ERROR_KINDS = Object.freeze([
  'TimeoutError',
  'HttpStatusError',
  'NavigationError',
  'RouteMismatchError',
  'ErrorBoundaryError',
  'PageRuntimeError',
  'TargetClosedError',
  'PageNotCreated',
  'AbortError',
  'SecurityError',
  'NetworkError',
  'TypeError',
  'ReferenceError',
  'SyntaxError',
  'RangeError',
  'URIError',
  'EvalError',
  'Error',
])

const DIAGNOSTIC_ERROR_KIND_SET = new Set(DIAGNOSTIC_ERROR_KINDS)

const STANDARD_JS_ERROR_NAMES = new Set([
  'TimeoutError',
  'AbortError',
  'SecurityError',
  'NetworkError',
  'TypeError',
  'ReferenceError',
  'SyntaxError',
  'RangeError',
  'URIError',
  'EvalError',
])

const ALLOWED_STAGES = new Set([
  '初期化',
  'ページの初期読み込み (openPage / page.goto)',
  '画面枠の表示待ち (waitForSelector: main)',
  '画面枠の表示待ち (waitForSelector: form)',
  '本文の見出し・入力欄・数値の表示待ち (waitForFunction: main h1,main h2,main input,main [data-kpi-number])',
  '通信の完了待ち (waitForLoadState: networkidle)',
  'フォントの読み込み待ち (document.fonts.ready)',
  '画面到達とエラー境界の確認',
  '画面崩れの計測 (measurePage)',
  '空白量の計測',
])

const ALLOWED_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
const ALLOWED_READY_STATES = new Set(['loading', 'interactive', 'complete'])

const KNOWN_PATH_SEGMENTS = new Set([
  '_next',
  'accounts',
  'affiliates',
  'ai-connect',
  'analytics',
  'api',
  'applicants',
  'assets',
  'attention',
  'audit',
  'auth',
  'auto-replies',
  'billing',
  'booking',
  'bookings',
  'broadcasts',
  'calendar',
  'carousel',
  'chats',
  'chunks',
  'closures',
  'common',
  'config',
  'consultations',
  'conversions',
  'coupons',
  'css',
  'dashboard',
  'detail',
  'earning-rules',
  'edit',
  'events',
  'exceptions',
  'feature-settings',
  'features',
  'first-step',
  'folders',
  'fonts',
  'form-submissions',
  'forms',
  'friend-add-settings',
  'friends',
  'google',
  'health',
  'hq',
  'images',
  'incidents',
  'inflow-links',
  'inventory',
  'items',
  'liff',
  'list',
  'login',
  'logout',
  'm',
  'me',
  'media',
  'members',
  'menus',
  'migrations',
  'mileage',
  'more',
  'nen-members',
  'new',
  'notifications',
  'occurrences',
  'operations',
  'organizations',
  'pending',
  'permissions',
  'postal-codes',
  'publish',
  'release-log',
  'reminders',
  'reports',
  'reservations',
  'restaurant-test',
  'rewards',
  'rich-menus',
  'roles',
  'rules',
  'runs',
  'scenarios',
  'schedules',
  'searches',
  'session',
  'settings',
  'slots',
  'staff',
  'static',
  'status',
  'store-comparison',
  'stores',
  'styles',
  'summaries',
  'summary',
  'tags',
  'talk',
  'templates',
  'today',
  'todo',
  'uploads',
  'users',
  'v8',
  'waitlist',
  'webhooks',
  'webinars',
])

function toSafeCount(value) {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0
}

function toSafeHttpStatus(value) {
  const num = Number(value)
  return Number.isInteger(num) && num >= 100 && num <= 599 ? num : 0
}

function sanitizeHttpMethod(method) {
  const upper = typeof method === 'string' ? method.toUpperCase() : ''
  return ALLOWED_HTTP_METHODS.has(upper) ? upper : 'OTHER'
}

export function createDiagnosticStageError(diagnosticKind, httpStatus = null) {
  const kind = DIAGNOSTIC_ERROR_KIND_SET.has(diagnosticKind) ? diagnosticKind : 'Error'
  const error = new Error(kind)
  error.name = kind
  error.diagnosticKind = kind
  if (Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599) {
    error.httpStatus = httpStatus
  }
  return error
}

export function classifyDiagnosticError(error) {
  if (error && typeof error === 'object' && DIAGNOSTIC_ERROR_KIND_SET.has(error.diagnosticKind)) {
    return error.diagnosticKind
  }
  const rawName = typeof error?.name === 'string' ? error.name : ''
  const rawMessage = typeof error?.message === 'string' ? error.message : ''
  if (
    rawName === 'TimeoutError'
    || /Timeout \d+ms exceeded|fonts timeout|screen-state-inspect-timeout/i.test(rawMessage)
  ) {
    return 'TimeoutError'
  }
  if (/指定画面のHTTP応答が正常ではありません/.test(rawMessage)) {
    return 'HttpStatusError'
  }
  if (
    rawName === 'TargetClosedError'
    || /Target page, context or browser has been closed/i.test(rawMessage)
  ) {
    return 'TargetClosedError'
  }
  if (/net::ERR_|Navigation failed|page\.goto/i.test(rawMessage)) {
    return 'NavigationError'
  }
  if (STANDARD_JS_ERROR_NAMES.has(rawName)) {
    return rawName
  }
  return 'Error'
}

function classifyNetworkFailure(errorText) {
  const text = typeof errorText === 'string' ? errorText : ''
  if (/ERR_ABORTED|aborted/i.test(text)) return 'AbortError'
  if (/ERR_TIMED_OUT|timed out/i.test(text)) return 'TimeoutError'
  if (/ERR_CONNECTION_REFUSED/i.test(text)) return 'ConnectionRefusedError'
  if (/ERR_CONNECTION_RESET|ERR_SOCKET_NOT_CONNECTED|ERR_EMPTY_RESPONSE/i.test(text)) {
    return 'ConnectionResetError'
  }
  if (/ERR_NAME_NOT_RESOLVED/i.test(text)) return 'DnsError'
  return 'NetworkError'
}

/**
 * origin・userinfo・query・hash をすべて落とし、
 * 決まった語以外の経路区切りはすべて `:id` へ置き換える。
 */
export function sanitizeDiagnosticUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return ''
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('data:')) return 'data:'
  if (trimmed.startsWith('blob:')) return 'blob:'
  if (trimmed === 'about:blank') return 'about:blank'
  try {
    const parsed = new URL(trimmed, 'http://diagnostic.invalid')
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '/:id'
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (segments.length === 0) return '/'
    return '/' + segments.map(segment => (KNOWN_PATH_SEGMENTS.has(segment) ? segment : ':id')).join('/')
  } catch {
    return '/:id'
  }
}

export async function waitForFontsReady(page, timeoutMs = DEFAULT_ROUTE_TIMEOUT_MS) {
  let timer
  try {
    await Promise.race([
      page.evaluate(() => document.fonts.ready.then(() => true)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(createDiagnosticStageError('TimeoutError')), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function emptyUnavailableState(path, errorKind) {
  return {
    available: false,
    path,
    readyState: null,
    hasMain: false,
    hasForm: false,
    readyTargetsCount: 0,
    headingCount: 0,
    skeletonCount: 0,
    loadingCount: 0,
    alertCount: 0,
    errorKind,
  }
}

async function inspectPageState(page) {
  if (!page) return emptyUnavailableState('', 'PageNotCreated')
  if (page.isClosed()) return emptyUnavailableState(sanitizeDiagnosticUrl(safePageUrl(page)), 'TargetClosedError')
  let timer
  try {
    const raw = await Promise.race([
      page.evaluate(() => {
        const main = document.querySelector('main')
        const skeletonCount = document.querySelectorAll(
          '[data-page-pending], [data-pending="true"], [data-skeleton], [data-list-state="loading"]',
        ).length
        const loadingCount = document.querySelectorAll(
          '[aria-busy="true"], [role="progressbar"], [data-list-state="loading"], [data-page-pending], [data-pending="true"]',
        ).length
        return {
          url: location.href,
          readyState: document.readyState,
          hasMain: Boolean(main),
          hasForm: Boolean(document.querySelector('form')),
          readyTargetsCount: document.querySelectorAll('main h1,main h2,main input,main [data-kpi-number]').length,
          headingCount: document.querySelectorAll('main h1,main h2,h1,h2').length,
          skeletonCount,
          loadingCount,
          alertCount: document.querySelectorAll('[role="alert"]').length,
        }
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(createDiagnosticStageError('TimeoutError')), 2_000)
      }),
    ])
    return {
      available: true,
      path: sanitizeDiagnosticUrl(raw?.url ?? ''),
      readyState: ALLOWED_READY_STATES.has(raw?.readyState) ? raw.readyState : null,
      hasMain: Boolean(raw?.hasMain),
      hasForm: Boolean(raw?.hasForm),
      readyTargetsCount: toSafeCount(raw?.readyTargetsCount),
      headingCount: toSafeCount(raw?.headingCount),
      skeletonCount: toSafeCount(raw?.skeletonCount),
      loadingCount: toSafeCount(raw?.loadingCount),
      alertCount: toSafeCount(raw?.alertCount),
    }
  } catch (error) {
    return emptyUnavailableState(sanitizeDiagnosticUrl(safePageUrl(page)), classifyDiagnosticError(error))
  } finally {
    clearTimeout(timer)
  }
}

function safePageUrl(page) {
  try {
    return page.url()
  } catch {
    return ''
  }
}

function formatPendingList(items) {
  if (!items.length) return 'なし'
  return items
    .slice(0, 5)
    .map(item => `${item.method} ${item.path} (${item.elapsedMs}ms)`)
    .join(', ') + (items.length > 5 ? ` ほか${items.length - 5}件` : '')
}

function formatFailedList(items, totalCount) {
  return items
    .slice(0, 5)
    .map(item => `${item.method} ${item.path} (${item.errorKind}, ${item.elapsedMs}ms)`)
    .join(', ') + (totalCount > 5 ? ` ほか${totalCount - 5}件` : '')
}

function formatHttpErrorList(items, totalCount) {
  return items
    .slice(0, 5)
    .map(item => `${item.status} ${item.method} ${item.path}`)
    .join(', ') + (totalCount > 5 ? ` ほか${totalCount - 5}件` : '')
}

export function createRouteLoadTracker({ route, width, side = 'head' }) {
  const startedAt = Date.now()
  const safeSide = side === 'base' ? 'base' : 'head'
  const safeRoute = sanitizeDiagnosticUrl(route)
  const safeWidth = toSafeCount(width)
  let stage = '初期化'
  let stageStartedAt = startedAt
  let snapshot = null
  const inFlight = new Map()
  const failedRequests = []
  const httpErrors = []
  const pageErrorKinds = []
  let failedRequestCount = 0
  let httpErrorCount = 0
  let pageErrorCount = 0
  let consoleErrorCount = 0

  return {
    setStage(nextStage) {
      stage = ALLOWED_STAGES.has(nextStage) ? nextStage : '初期化'
      stageStartedAt = Date.now()
    },
    recordPageError(error) {
      pageErrorCount += 1
      if (pageErrorKinds.length < 10) {
        pageErrorKinds.push(classifyDiagnosticError(error))
      }
    },
    attach(page) {
      page.on('request', request => {
        const path = sanitizeDiagnosticUrl(request.url())
        if (!path || path === 'data:' || path === 'blob:') return
        inFlight.set(request, {
          method: sanitizeHttpMethod(request.method()),
          path,
          startedAt: Date.now(),
        })
      })
      page.on('requestfinished', request => {
        inFlight.delete(request)
      })
      page.on('requestfailed', request => {
        const tracked = inFlight.get(request)
        const started = tracked?.startedAt ?? startedAt
        const path = tracked?.path ?? sanitizeDiagnosticUrl(request.url())
        inFlight.delete(request)
        if (!path || path === 'data:' || path === 'blob:') return
        failedRequestCount += 1
        if (failedRequests.length < 20) {
          failedRequests.push({
            method: tracked?.method ?? sanitizeHttpMethod(request.method()),
            path,
            errorKind: classifyNetworkFailure(request.failure()?.errorText),
            elapsedMs: toSafeCount(Date.now() - started),
          })
        }
      })
      page.on('response', response => {
        const status = toSafeHttpStatus(response.status())
        if (status < 400) return
        const path = sanitizeDiagnosticUrl(response.url())
        if (!path || path === 'data:' || path === 'blob:') return
        httpErrorCount += 1
        if (httpErrors.length < 20) {
          const request = response.request()
          httpErrors.push({
            method: sanitizeHttpMethod(request.method()),
            path,
            status,
          })
        }
      })
      page.on('console', message => {
        if (message.type() === 'error') {
          consoleErrorCount += 1
        }
      })
    },
    async captureScreenState(page) {
      if (!snapshot) {
        snapshot = await inspectPageState(page)
      }
      return snapshot
    },
    async buildFailure(error, page) {
      if (error?.diagnosis) return error
      const screenState = await this.captureScreenState(page)
      const now = Date.now()
      const stageElapsedMs = toSafeCount(now - stageStartedAt)
      const totalElapsedMs = toSafeCount(now - startedAt)
      const pendingRequests = [...inFlight.values()].map(item => ({
        method: item.method,
        path: item.path,
        elapsedMs: toSafeCount(now - item.startedAt),
      }))
      const errorKind = classifyDiagnosticError(error)
      const httpStatus = toSafeHttpStatus(error?.httpStatus)
      const diagnosis = {
        side: safeSide,
        route: safeRoute,
        width: safeWidth,
        waitingFor: stage,
        errorKind,
        ...(httpStatus >= 100 ? { httpStatus } : {}),
        stageElapsedMs,
        totalElapsedMs,
        counts: {
          pendingRequests: pendingRequests.length,
          failedRequests: failedRequestCount,
          httpErrors: httpErrorCount,
          pageErrors: pageErrorCount,
          consoleErrors: consoleErrorCount,
        },
        pendingRequests,
        failedRequests: [...failedRequests],
        httpErrors: [...httpErrors],
        pageErrorKinds: [...pageErrorKinds],
        screenState,
      }
      const parts = [
        `例外=${errorKind}${httpStatus >= 100 ? `(${httpStatus})` : ''}`,
        `[対象=${safeSide} 待機=${stage} (${stageElapsedMs}ms/${totalElapsedMs}ms)]`,
        `未完了通信(${pendingRequests.length}件)=${formatPendingList(pendingRequests)}`,
      ]
      if (failedRequestCount > 0) {
        parts.push(`通信失敗(${failedRequestCount}件)=${formatFailedList(failedRequests, failedRequestCount)}`)
      }
      if (httpErrorCount > 0) {
        parts.push(`HTTP異常(${httpErrorCount}件)=${formatHttpErrorList(httpErrors, httpErrorCount)}`)
      }
      if (pageErrorCount > 0) {
        parts.push(`画面例外(${pageErrorCount}件)=${pageErrorKinds.join(',')}`)
      }
      if (consoleErrorCount > 0) {
        parts.push(`console異常(${consoleErrorCount}件)`)
      }
      parts.push(
        `画面状態=path=${screenState.path || '/'} readyState=${screenState.readyState ?? 'unknown'} main=${Number(screenState.hasMain)} readyTargets=${screenState.readyTargetsCount} skeleton=${screenState.skeletonCount} loading=${screenState.loadingCount} alert=${screenState.alertCount}`,
      )
      const enriched = new Error(parts.join(' | '))
      enriched.name = errorKind
      enriched.diagnosis = diagnosis
      return enriched
    },
  }
}
