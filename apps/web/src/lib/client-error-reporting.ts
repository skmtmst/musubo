import { fetchApi } from './api'

const RECENT_WINDOW_MS = 60_000
const INITIAL_RETRY_WINDOW_MS = 10_000
const MAX_TRACKED_KEYS = 200
const recentReports = new Map<string, { until: number; failures: number }>()

function pruneExpiredReports(now: number): void {
  if (recentReports.size <= MAX_TRACKED_KEYS) return
  for (const [trackedKey, entry] of recentReports) {
    if (now >= entry.until) recentReports.delete(trackedKey)
  }
}

function retryBackoffMs(failures: number): number {
  return Math.min(RECENT_WINDOW_MS, INITIAL_RETRY_WINDOW_MS * (2 ** Math.max(0, failures - 1)))
}

function errorDetails(value: unknown): { message: string; stack?: string; code?: string } {
  const code = value && typeof value === 'object' && 'code' in value && typeof value.code === 'string'
    ? value.code
    : undefined
  if (value instanceof Error) return { message: value.message || value.name, stack: value.stack, code }
  if (typeof value === 'string') return { message: value }
  try {
    return { message: JSON.stringify(value), code }
  } catch {
    return { message: String(value), code }
  }
}

export function clearClientErrorReportSuppression(): void {
  recentReports.clear()
}

export async function reportClientRuntimeError(value: unknown, source: string): Promise<void> {
  if (typeof window === 'undefined') return
  const details = errorDetails(value)
  const path = `${window.location.origin}${window.location.pathname}`
  const key = `${source}:${path}:${details.code ?? ''}:${details.message}`
  const now = Date.now()
  const existing = recentReports.get(key)
  if (existing && now < existing.until) return
  pruneExpiredReports(now)
  const previousFailures = existing?.failures ?? 0
  const inFlightUntil = now + RECENT_WINDOW_MS
  recentReports.set(key, { until: inFlightUntil, failures: previousFailures })
  try {
    const result = await fetchApi<{ success?: boolean; delivered?: boolean }>('/api/client-errors', {
      method: 'POST',
      body: JSON.stringify({
        message: `[${source}] ${details.message}`.slice(0, 2_000),
        code: details.code?.slice(0, 64),
        stack: details.stack?.slice(0, 8_000),
        path,
        occurredAt: new Date().toISOString(),
      }),
    })
    if (result?.success === false) {
      const failures = previousFailures + 1
      if (recentReports.get(key)?.until === inFlightUntil) {
        recentReports.set(key, { until: now + retryBackoffMs(failures), failures })
      }
      return
    }
    if (recentReports.get(key)?.until === inFlightUntil) {
      recentReports.set(key, { until: now + RECENT_WINDOW_MS, failures: 0 })
    }
  } catch (caught) {
    const failures = previousFailures + 1
    if (recentReports.get(key)?.until === inFlightUntil) {
      recentReports.set(key, { until: now + retryBackoffMs(failures), failures })
    }
    throw caught
  }
}
