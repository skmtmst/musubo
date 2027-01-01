// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ registered: [] as unknown[], reported: [] as unknown[][] }))
vi.mock('@/lib/client-error-reporting', () => ({
  reportClientRuntimeError: async (...args: unknown[]) => { calls.reported.push(args) },
}))
vi.mock('@/lib/late-error-report', async (original) => {
  const actual = await original<typeof import('@/lib/late-error-report')>()
  const registerErrorReport: typeof actual.registerErrorReport = (report) => {
    calls.registered.push(report)
    actual.registerErrorReport(report)
  }
  return { ...actual, registerErrorReport }
})

import './client-error-reporter'
import GlobalError from '@/app/global-error'
import { reportClientRuntimeError } from '@/lib/client-error-reporting'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('外枠を読んだ時点で報告の口を預け、全体のエラー画面が同じ口で1回だけ報告する', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(calls.registered).toEqual([reportClientRuntimeError])
  const error = new TypeError('x')
  render(<GlobalError error={error} reset={vi.fn()} />)
  await waitFor(() => expect(calls.reported).toEqual([[error, 'next.global-error']]))
})
