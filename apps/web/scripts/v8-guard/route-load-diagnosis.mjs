/** 画面見張りの読み込み失敗時に、待機段階・未完了通信・画面状態を収集する。 */

export const DEFAULT_ROUTE_TIMEOUT_MS = 30_000

const SENSITIVE_QUERY_KEYS = /^(?:token|access_token|refresh_token|key|api_key|secret|password|code|invite)$/i

export function sanitizeDiagnosticUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return ''
  if (rawUrl.startsWith('data:')) return 'data:...'
  if (rawUrl.startsWith('blob:')) return 'blob:...'
  try {
    const parsed = new URL(rawUrl)
    parsed.hash = ''
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.test(key)) parsed.searchParams.set(key, '***')
    }
    return parsed.toString()
  } catch {
    return rawUrl.slice(0, 200)
  }
}

export async function waitForFontsReady(page, timeoutMs = DEFAULT_ROUTE_TIMEOUT_MS) {
  let timer
  try {
    await Promise.race([
      page.evaluate(() => document.fonts.ready.then(() => true)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`document.fonts.ready: Timeout ${timeoutMs}ms exceeded.`)), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function inspectPageState(page) {
  if (!page) return { available: false, reason: 'page-not-created' }
  if (page.isClosed()) return { available: false, reason: 'page-closed', url: sanitizeDiagnosticUrl(safePageUrl(page)) }
  let timer
  try {
    return await Promise.race([
      page.evaluate(() => {
        const main = document.querySelector('main')
        const visible = el => {
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return false
          const cs = getComputedStyle(el)
          return cs.display !== 'none' && cs.visibility !== 'hidden'
        }
        const norm = value => (value || '').replace(/\s+/g, ' ').trim()
        const headings = [...document.querySelectorAll('main h1,main h2,h1,h2')]
          .map(el => norm(el.textContent))
          .filter(Boolean)
          .slice(0, 5)
        const visibleHeadings = [...document.querySelectorAll('main h1,main h2')]
          .filter(visible)
          .map(el => norm(el.textContent))
          .filter(Boolean)
          .slice(0, 5)
        const markers = []
        for (const selector of [
          '[aria-busy="true"]',
          '[data-list-state]',
          '[data-page-pending]',
          '[data-pending="true"]',
          '[data-target-missing]',
          '[role="progressbar"]',
          '[role="alert"]',
        ]) {
          for (const el of document.querySelectorAll(selector)) {
            if (markers.length >= 10) break
            const label = selector === '[data-list-state]'
              ? `data-list-state=${el.getAttribute('data-list-state')}`
              : selector === '[data-target-missing]'
                ? `data-target-missing=${el.getAttribute('data-target-missing') || 'true'}`
                : selector
            const text = norm(el.textContent).slice(0, 60)
            markers.push(text ? `${label}(${text})` : label)
          }
        }
        const textSource = main?.innerText || document.body?.innerText || ''
        return {
          available: true,
          url: location.href,
          title: document.title,
          readyState: document.readyState,
          fontsStatus: document.fonts?.status ?? null,
          hasMain: Boolean(main),
          hasForm: Boolean(document.querySelector('form')),
          readyTargetsCount: document.querySelectorAll('main h1,main h2,main input,main [data-kpi-number]').length,
          headings,
          visibleHeadings,
          markers: [...new Set(markers)],
          textExcerpt: norm(textSource).slice(0, 180),
        }
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('screen-state-inspect-timeout')), 2_000)
      }),
    ])
  } catch (error) {
    return {
      available: false,
      url: sanitizeDiagnosticUrl(safePageUrl(page)),
      inspectError: error?.message ?? String(error),
    }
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
    .map(item => `${item.method} ${item.url} (${item.resourceType}, ${item.elapsedMs}ms)`)
    .join(', ') + (items.length > 5 ? ` ほか${items.length - 5}件` : '')
}

function formatFailedList(items) {
  return items
    .slice(0, 5)
    .map(item => `${item.method} ${item.url} (${item.errorText}, ${item.elapsedMs}ms)`)
    .join(', ') + (items.length > 5 ? ` ほか${items.length - 5}件` : '')
}

function formatHttpErrorList(items) {
  return items
    .slice(0, 5)
    .map(item => `${item.status} ${item.method} ${item.url}`)
    .join(', ') + (items.length > 5 ? ` ほか${items.length - 5}件` : '')
}

export function createRouteLoadTracker({ baseUrl, route, width, side = 'head' }) {
  const startedAt = Date.now()
  let stage = '初期化'
  let stageStartedAt = startedAt
  let snapshot = null
  const inFlight = new Map()
  const failedRequests = []
  const httpErrors = []
  const pageErrors = []
  const consoleErrors = []

  return {
    setStage(nextStage) {
      stage = nextStage
      stageStartedAt = Date.now()
    },
    recordPageError(error) {
      if (pageErrors.length < 10) pageErrors.push((error?.message ?? String(error)).slice(0, 200))
    },
    attach(page) {
      page.on('request', request => {
        const url = sanitizeDiagnosticUrl(request.url())
        if (url === 'data:...' || url === 'blob:...') return
        inFlight.set(request, {
          method: request.method(),
          url,
          resourceType: request.resourceType(),
          startedAt: Date.now(),
        })
      })
      page.on('requestfinished', request => {
        inFlight.delete(request)
      })
      page.on('requestfailed', request => {
        const started = inFlight.get(request)?.startedAt ?? startedAt
        const url = inFlight.get(request)?.url ?? sanitizeDiagnosticUrl(request.url())
        inFlight.delete(request)
        if (url === 'data:...' || url === 'blob:...') return
        if (failedRequests.length < 20) {
          failedRequests.push({
            method: request.method(),
            url,
            resourceType: request.resourceType(),
            errorText: request.failure()?.errorText ?? 'unknown',
            elapsedMs: Date.now() - started,
          })
        }
      })
      page.on('response', response => {
        if (response.status() < 400 || httpErrors.length >= 20) return
        const request = response.request()
        httpErrors.push({
          method: request.method(),
          url: sanitizeDiagnosticUrl(response.url()),
          status: response.status(),
          resourceType: request.resourceType(),
        })
      })
      page.on('console', message => {
        if (message.type() === 'error' && consoleErrors.length < 10) {
          consoleErrors.push(message.text().slice(0, 200))
        }
      })
    },
    async captureScreenState(page) {
      if (!snapshot) {
        const raw = await inspectPageState(page)
        snapshot = raw.url ? { ...raw, url: sanitizeDiagnosticUrl(raw.url) } : raw
      }
      return snapshot
    },
    async buildFailure(error, page) {
      if (error?.diagnosis) return error
      const screenState = await this.captureScreenState(page)
      const now = Date.now()
      const pendingRequests = [...inFlight.values()].map(item => ({
        method: item.method,
        url: item.url,
        resourceType: item.resourceType,
        elapsedMs: now - item.startedAt,
      }))
      const originalError = (error?.message ?? String(error)).replace(/\s+/g, ' ').trim()
      const diagnosis = {
        side,
        baseUrl: sanitizeDiagnosticUrl(baseUrl),
        route,
        width,
        waitingFor: stage,
        stageElapsedMs: now - stageStartedAt,
        totalElapsedMs: now - startedAt,
        originalError,
        pendingRequests,
        failedRequests: [...failedRequests],
        httpErrors: [...httpErrors],
        pageErrors: [...pageErrors],
        consoleErrors: [...consoleErrors],
        screenState,
      }
      const parts = [
        originalError,
        `[対象=${side} 待機=${stage} (${diagnosis.stageElapsedMs}ms/${diagnosis.totalElapsedMs}ms)]`,
        `未完了通信(${pendingRequests.length}件)=${formatPendingList(pendingRequests)}`,
      ]
      if (failedRequests.length) parts.push(`通信失敗(${failedRequests.length}件)=${formatFailedList(failedRequests)}`)
      if (httpErrors.length) parts.push(`HTTP異常(${httpErrors.length}件)=${formatHttpErrorList(httpErrors)}`)
      if (pageErrors.length) parts.push(`画面例外=${JSON.stringify(pageErrors)}`)
      parts.push(`画面状態=${JSON.stringify({
        url: screenState.url ?? null,
        readyState: screenState.readyState ?? null,
        fontsStatus: screenState.fontsStatus ?? null,
        hasMain: screenState.hasMain ?? false,
        readyTargetsCount: screenState.readyTargetsCount ?? 0,
        headings: screenState.headings ?? [],
        markers: screenState.markers ?? [],
        textExcerpt: screenState.textExcerpt ?? '',
        ...(screenState.inspectError ? { inspectError: screenState.inspectError } : {}),
      })}`)
      const enriched = new Error(parts.join(' | '), { cause: error })
      enriched.diagnosis = diagnosis
      return enriched
    },
  }
}
