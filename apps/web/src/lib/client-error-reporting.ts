import { fetchApi } from './api'

const RECENT_WINDOW_MS = 60_000
const recentReports = new Map<string, number>()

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
  if (now - (recentReports.get(key) || 0) < RECENT_WINDOW_MS) return
  recentReports.set(key, now)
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
    if (result?.success === false || result?.delivered === false) {
      if (recentReports.get(key) === now) recentReports.delete(key)
    }
  } catch (caught) {
    if (recentReports.get(key) === now) recentReports.delete(key)
    throw caught
  }
}
