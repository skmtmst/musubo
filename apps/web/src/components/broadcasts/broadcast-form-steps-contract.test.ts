// @vitest-environment happy-dom
import React, { act } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { broadcastSaveProblem, broadcastStepPassed, broadcastStepProblems } from './broadcast-step-gate'
import { TITLE_MAX } from './broadcast-form-model'

const mocks = vi.hoisted(() => ({
  preflight: vi.fn(),
  create: vi.fn(async () => ({ success: true, data: { id: 'draft', version: 1 } })),
  update: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const empty = async () => ({ success: true, data: [] })
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        create: mocks.create,
        update: mocks.update,
        get: vi.fn(),
        list: empty,
        preflight: mocks.preflight,
        approval: { config: async () => ({ success: true, data: { threshold: 1000, singleOperator: false } }), request: vi.fn(), candidates: empty },
      },
      folders: { list: empty },
      scenarios: { list: empty },
      commonVars: { list: empty },
      friendFields: { list: empty },
      broadcastMessageAssets: { list: empty },
      templates: { list: empty },
      commonActions: { resources: async () => ({ success: true, data: { commonActions: [] } }) },
      accountSettings: { getTestRecipients: async () => ({ success: true, data: [] }) },
    },
  }
})
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/broadcasts/new',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))

import BroadcastForm from './broadcast-form'

beforeEach(() => {
  mocks.preflight.mockResolvedValue({ success: true, data: { audienceCount: 37, hiddenExcluded: 0, warnings: [] } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('作成画面の5段の帯', () => {
  it('送信設定は「今すぐ」か、日付と時刻がそろって初めて済みになる', () => {
    const base = { title: '配信', titleMax: TITLE_MAX, audienceProblem: '', bubbleProblem: '', buttonProblem: '', lengthProblem: null, scheduledTime: '10:00', now: 0, quotaInsufficient: false, stepped: true }
    expect(broadcastStepPassed(broadcastStepProblems({ ...base, sendMode: 'now', scheduledDate: '', scheduledAt: null }), 'schedule')).toBe(true)
    expect(broadcastStepPassed(broadcastStepProblems({ ...base, sendMode: 'scheduled', scheduledDate: '', scheduledAt: null }), 'schedule')).toBe(false)
    expect(broadcastStepPassed(broadcastStepProblems({ ...base, sendMode: 'scheduled', scheduledDate: '2026-11-01', scheduledAt: '2026-11-01T01:00:00.000Z' }), 'schedule')).toBe(true)
  })
})

describe('配信名の字数', () => {
  it('上限を超えたら保存の検査で止める', () => {
    const base = { titleMax: TITLE_MAX, audienceProblem: '', bubbleProblem: '', buttonProblem: '', lengthProblem: null, sendMode: 'now' as const, scheduledDate: '', scheduledTime: '10:00', scheduledAt: null, now: 0, quotaInsufficient: false, stepped: true }
    expect(broadcastSaveProblem(broadcastStepProblems({ ...base, title: 'あ'.repeat(TITLE_MAX + 1) }))).toBe(`配信名は${TITLE_MAX}文字までにしてください`)
    expect(broadcastSaveProblem(broadcastStepProblems({ ...base, title: 'あ'.repeat(TITLE_MAX) }))).toBe('')
  })
})

describe('予約の注意書き', () => {
  it('予約の注意書きは送信直前の再集計を案内し、この画面で読めない送信枠を約束しない', async () => {
    const { container } = render(
      React.createElement(BroadcastForm, {
        initialScheduledDate: '2099-10-05',
        initialScheduledTime: '10:00',
        currentStep: 'schedule',
        tags: [],
        onSuccess: () => {},
        onCancel: () => {},
      }),
    )
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    const section = container.querySelector('#broadcast-step-schedule') as HTMLElement
    expect(section).not.toBeNull()
    const notices = Array.from(section.querySelectorAll('[data-design-part="notice"]'))
    const scheduledNotice = notices.find((el) => el.textContent?.includes('もう一度対象を数え直してから送ります'))
    expect(scheduledNotice).toBeTruthy()
    expect(scheduledNotice!.textContent).not.toContain('送信枠')
  })
})
