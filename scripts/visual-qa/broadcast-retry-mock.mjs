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
