export function broadcastRetryScopeMock(pathname, retryableCount) {
  const matched = pathname.match(/^\/api\/broadcasts\/([^/]+)\/retry-scope$/)
  if (!matched) return null
  return {
    success: true,
    data: {
      version: 1,
      retryableCount,
      inactiveAccountCount: 0,
      outOfScopeUnsentCount: 0,
      retryBreakdown: { rateLimited: retryableCount, stopped: 0, interpolation: 0, coupon: 0, unsent: 0 },
      retryScopes: {
        all: { before: '2026-10-01T05:00:00.000Z', includeStopped: true, expectedCount: retryableCount, token: `visual-qa-retry-all-${matched[1]}` },
        withoutStopped: { before: '2026-10-01T05:00:00.000Z', includeStopped: false, expectedCount: retryableCount, token: `visual-qa-retry-without-${matched[1]}` },
      },
    },
  }
}

export function hqBroadcastRetryPreviewMock(method, pathname, sentRun, visualSentRun) {
  const matched = method === 'GET' ? /^\/api\/hq\/broadcasts\/([^/]+)\/targets\/([^/]+)\/retry-preview$/.exec(pathname) : null
  if (!matched) return null
  const runId = decodeURIComponent(matched[1])
  const accountId = decodeURIComponent(matched[2])
  const runSource = runId === 'hq-visual-sent' ? visualSentRun : sentRun
  const target = runSource.targets.find((item) => item.accountId === accountId)
  const count = target?.retryableCount ?? 0
  return { success: true, data: { count, token: `mock-hq-retry-${accountId}-${count}` } }
}

export function scopedTagsMock(tags, query) {
  const accountId = query.get('account_id') || query.get('accountId')
  return {
    success: true,
    data: accountId ? tags.map((tag) => ({ ...tag, lineAccountId: accountId })) : tags,
  }
}

export const WEBHOOK_INTERACTIONS_RETRY_SCOPE = {
  since: '2026-08-31T15:00:00.000Z',
  before: '2026-09-30T01:15:00.000Z',
  token: 'mock-webhook-retry-scope',
  maxRowId: 2,
  expectedCount: 2,
}

export const WEBHOOK_BULK_RETRY_RESULT = {
  requested: 2,
  succeeded: 2,
  failed: 0,
  skipped: 0,
  remaining: 0,
  needsReview: 0,
  excluded: 0,
}
