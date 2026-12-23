// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity, readStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const mocks = vi.hoisted(() => ({
  scenario: vi.fn(),
  tags: vi.fn(),
  templates: vi.fn(),
  invalidateScenario: vi.fn(),
  draftGet: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('id=sc-1'),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/scenarios/first-step',
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>{children}</a>
  ),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    accounts: [{ id: 'acc-1', name: '見本アカウント' }],
    selectedAccountId: 'acc-1',
    loading: false,
  }),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => readStaffIdentity()?.role ?? null,
}))
vi.mock('@/components/scenarios/scenario-reference-data', () => ({
  scenarioReferenceData: {
    scenario: mocks.scenario,
    tags: mocks.tags,
    templates: mocks.templates,
    invalidateScenario: mocks.invalidateScenario,
  },
}))
vi.mock('@/components/scenarios/insert-toolbar', () => ({ default: () => null }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      scenarioDrafts: {
        ...actual.api.scenarioDrafts,
        get: mocks.draftGet,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import ScenarioFirstStepV8 from './first-step'

const baseScenario = {
  id: 'sc-1',
  name: '見本シナリオ',
  lineAccountId: 'acc-1',
  deliveryMode: 'elapsed' as const,
  steps: [
    {
      id: 'step-1',
      scenarioId: 'sc-1',
      stepOrder: 1,
      messageType: 'text' as const,
      messageContent: 'はじめましての本文',
      offsetDays: 0,
      offsetMinutes: 30,
      delayMinutes: 0,
      deliveryTime: null,
      templateId: null,
      question: null,
      targetCondition: null,
    },
  ],
}

const sampleScenario = { ...baseScenario, steps: [{ ...baseScenario.steps[0], targetCondition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tg-1' }], groups: [] } }] }
const tagField = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('button')?.getAttribute('aria-label') === '絞り込みに使うタグ' || el.querySelector('[aria-label="絞り込みに使うタグ"]'))

describe('1通目の絞り込みに使うタグは、候補の読み込みの状態を分けて出す', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    forgetSessionSnapshot()
    verifiedStaffRole('owner')
    mocks.scenario.mockResolvedValue({ success: true, data: sampleScenario })
    mocks.templates.mockResolvedValue({ success: true, data: [] })
    mocks.draftGet.mockRejectedValue(new ApiError(404, 'not_found', 'not_found'))
  })
  afterEach(() => { cleanup(); forgetStaffIdentity(); forgetSessionSnapshot() })

  it('タグを読み込み中は、赤くせず読み込み中と出す', async () => {
    mocks.tags.mockReturnValue(new Promise(() => {}))
    render(<ScenarioFirstStepV8 />)
    await waitFor(() => expect(tagField()).toBeTruthy())
    expect(tagField()!.textContent).toContain('読み込み中')
    expect(tagField()!.querySelector('[aria-invalid="true"]')).toBeNull()
  })
  it('タグを読み込めなかった時は、読み込めなかったと出す', async () => {
    mocks.tags.mockResolvedValue({ success: false, error: 'network' })
    render(<ScenarioFirstStepV8 />)
    await waitFor(() => expect(tagField()?.textContent).toContain('タグを読み込めませんでした'))
    expect(tagField()!.querySelector('[aria-invalid="true"]')).toBeNull()
  })
  it('読み込んだタグに無い時は、選び直しを求める', async () => {
    mocks.tags.mockResolvedValue({ success: true, data: [{ id: 'tg-9', name: '常連', color: '#000000' }] })
    render(<ScenarioFirstStepV8 />)
    await waitFor(() => expect(tagField()?.textContent).toContain('タグは今は選べません'))
    expect(tagField()!.querySelector('[aria-invalid="true"]')).not.toBeNull()
  })
})
