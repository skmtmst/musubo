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

const nav = vi.hoisted(() => ({ id: 'sc-1' }))
const mocks = vi.hoisted(() => ({
  scenario: vi.fn(),
  tags: vi.fn(),
  templates: vi.fn(),
  invalidateScenario: vi.fn(),
  draftGet: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(`id=${nav.id}`),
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
    nav.id = 'sc-1'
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

const templateScenario = { ...baseScenario, steps: [{ ...baseScenario.steps[0], templateId: 'tpl-1' }] }
const cleanupDialogs = () => { const cancel = screen.queryAllByRole('button', { name: 'キャンセル' }).at(-1); if (cancel) fireEvent.click(cancel) }
const fieldOf = (label: string) => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector(`button[aria-label^="${label}"]`))

describe('1通目のテンプレートとタグの候補は、シナリオごとに読み直す', () => {
  beforeEach(() => {
    nav.id = 'sc-1'
    vi.clearAllMocks()
    forgetSessionSnapshot()
    verifiedStaffRole('owner')
    mocks.draftGet.mockRejectedValue(new ApiError(404, 'not_found', 'not_found'))
  })
  afterEach(() => { cleanup(); forgetStaffIdentity(); forgetSessionSnapshot() })

  it('テンプレートを読み込み中は、保存済みのテンプレートを読み込み中と出す', async () => {
    mocks.scenario.mockResolvedValue({ success: true, data: templateScenario })
    mocks.tags.mockResolvedValue({ success: true, data: [] })
    mocks.templates.mockReturnValue(new Promise(() => {}))
    render(<ScenarioFirstStepV8 />)
    await waitFor(() => expect(fieldOf('配信するテンプレート')).toBeTruthy())
    expect(fieldOf('配信するテンプレート')!.textContent).toContain('読み込み中')
    expect(fieldOf('配信するテンプレート')!.textContent).not.toContain('選べません')
  })
  it('テンプレートを読み込めなかった時は、読み込めなかったと出す', async () => {
    mocks.scenario.mockResolvedValue({ success: true, data: templateScenario })
    mocks.tags.mockResolvedValue({ success: true, data: [] })
    mocks.templates.mockRejectedValue(new Error('network'))
    render(<ScenarioFirstStepV8 />)
    await waitFor(() => expect(fieldOf('配信するテンプレート')?.textContent).toContain('テンプレートを読み込めませんでした'))
  })
  it('別のアカウントのシナリオへ切り替えて読めなかった時、前のアカウントのタグとテンプレートを候補に残さない', async () => {
    const tagged = { ...templateScenario, steps: [{ ...templateScenario.steps[0], targetCondition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tg-a' }], groups: [] } }] }
    const other = { ...tagged, id: 'sc-2', lineAccountId: 'acc-2', steps: [{ ...tagged.steps[0], scenarioId: 'sc-2' }] }
    mocks.scenario.mockImplementation(async (id: string) => ({ success: true, data: id === 'sc-1' ? tagged : other }))
    mocks.tags.mockImplementation(async (accountId?: string) => accountId === 'acc-1' ? { success: true, data: [{ id: 'tg-a', name: '前の店のタグ', color: '#000000' }] } : { success: false, error: 'network' })
    mocks.templates.mockImplementation(async (accountId?: string) => accountId === 'acc-1' ? { success: true, data: [{ id: 'tpl-a', name: '前の店のテンプレート', messageType: 'text', messageContent: 'a' }] } : { success: false, error: 'network' })
    const view = render(<ScenarioFirstStepV8 />)
    await waitFor(() => expect(fieldOf('配信するテンプレート')?.textContent).toContain('テンプレートは今は選べません'))
    await waitFor(() => expect(tagField()?.textContent).toContain('前の店のタグ'))
    nav.id = 'sc-2'
    view.rerender(<ScenarioFirstStepV8 />)
    await waitFor(() => expect(fieldOf('配信するテンプレート')?.textContent).toContain('テンプレートを読み込めませんでした'))
    await waitFor(() => expect(tagField()?.textContent).toContain('タグを読み込めませんでした'))
    fireEvent.click(fieldOf('配信するテンプレート')!.querySelector('button')!)
    expect(screen.queryByText('前の店のテンプレート')).toBeNull()
    cleanupDialogs()
    fireEvent.click(tagField()!.querySelector('button')!)
    expect(screen.queryByText('前の店のタグ')).toBeNull()
  })
})
