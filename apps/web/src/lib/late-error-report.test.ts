import { beforeEach, expect, it, vi } from 'vitest'

const reporting = vi.hoisted(() => ({ loads: 0, failures: 0, report: vi.fn(async () => undefined) }))

beforeEach(() => {
  vi.resetModules()
  reporting.loads = 0
  reporting.failures = 0
  reporting.report.mockReset().mockResolvedValue(undefined)
  vi.doMock('./client-error-reporting', () => {
    reporting.loads += 1
    if (reporting.loads <= reporting.failures) throw new Error('offline')
    return { reportClientRuntimeError: reporting.report }
  })
})

it('外枠が預けた口があれば、部品を取りに行かずに報告する', async () => {
  const { registerErrorReport, reportErrorLate } = await import('./late-error-report')
  const registered = vi.fn(async () => undefined)
  registerErrorReport(registered)
  const error = new Error('x')
  await reportErrorLate(error, 'next.global-error')
  expect(registered).toHaveBeenCalledExactlyOnceWith(error, 'next.global-error')
  expect(reporting.loads).toBe(0)
})

it('外枠より先に壊れた時は口を読み込み、1度の取得失敗では報告を落とさない', async () => {
  reporting.failures = 1
  const { reportErrorLate } = await import('./late-error-report')
  const error = new Error('x')
  await reportErrorLate(error, 'next.global-error')
  expect(reporting.loads).toBe(2)
  expect(reporting.report).toHaveBeenCalledExactlyOnceWith(error, 'next.global-error')
})

it('報告の送信に失敗しても二重に送らない', async () => {
  reporting.report.mockRejectedValue(new Error('relay failed'))
  const { reportErrorLate } = await import('./late-error-report')
  await expect(reportErrorLate(new Error('x'), 'next.global-error')).rejects.toThrow('relay failed')
  expect(reporting.report).toHaveBeenCalledTimes(1)
})
