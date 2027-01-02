// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any -- lightweight component mocks for interaction coverage */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  saved: null as any,
  replaced: [] as string[],
}))

vi.mock('next/navigation', () => ({
  usePathname: () => '/inflow-links/common/rules',
  useRouter: () => ({ replace: vi.fn((url: string) => state.replaced.push(url)) }),
  useSearchParams: () => new URLSearchParams('view=edit&id=rule-1&step=message'),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', accounts: [], loading: false }) }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/components/shared/condition-builder', () => ({ default: () => null }))
vi.mock('@/components/shared/list-state', () => ({ default: ({ title }: { title: string }) => <div>{title}</div> }))
vi.mock('@/components/shared/select', () => ({ default: ({ value, onChange, options }: any) => <select value={value} onChange={(e: any) => onChange?.(e.target.value)}>{options.map((i: any) => <option key={i.value} value={i.value}>{i.label}</option>)}</select> }))
vi.mock('@/components/shared/sticky-bar', () => ({ default: ({ actions }: any) => <div>{actions}</div> }))
vi.mock('@/components/shared/interpolation-input', () => ({
  default: ({ value, onValueChange, 'aria-label': ariaLabel }: any) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e: any) => onValueChange?.(e.target.value)} />
  ),
}))
vi.mock('@/components/shared/button', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/shared/button')>(),
  default: ({ href, children, ...props }: any) => href ? <a href={href}>{children}</a> : <button {...props}>{children}</button>,
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendAddRules: {
        list: vi.fn(async () => ({ success: true, data: { items: [], options: { routes: [{ id: 'r1', name: '店頭', kind: '未分類' }], scenarios: [], tags: [], folders: [] } } })),
        conflicts: vi.fn(async () => ({ success: true, data: { rules: [], conflicts: [] } })),
        get: vi.fn(async () => ({
          success: true,
          data: {
            rule: {
              id: 'rule-1', name: '初回あいさつ', friendKind: 'first_time', status: 'draft',
              isFallback: false, priority: 1, folderName: null, version: 1,
              definition: {
                routeIds: ['r1'], scenarioId: null, messageType: 'text',
                messageText: '友だち追加ありがとうございます！', timing: 'immediate', actions: [],
                friendCondition: '', activeFrom: null, activeUntil: null,
                deliveryChoices: { sendWelcomeMessage: true, startScenario: true, runActions: true },
                resendSuppressionHours: 24, unknownRouteAction: { sendCommonGuidance: true, notifyStaff: false },
                weekdays: [0, 1, 2, 3, 4, 5, 6], timeWindows: [],
              },
            },
            options: { routes: [{ id: 'r1', name: '店頭', kind: '未分類' }], scenarios: [], tags: [], folders: [] },
          },
        })),
        createDraft: vi.fn(),
        saveDraft: vi.fn(async (_id: string, payload: any) => { state.saved = payload; return { success: true, data: { id: 'rule-1', version: 2 } } }),
        test: vi.fn(),
      },
    },
  }
})

const { default: Editor } = await import('@/v8/friend-add/editor')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  window.history.replaceState(null, '', '/inflow-links/common/rules?view=edit&id=rule-1&step=message')
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  state.saved = null
  state.replaced = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.restoreAllMocks()
})

describe('友だち追加URLの決まり：ステップ3で「この画面で書く」に本文を入れたとき', () => {
  it('シナリオ未選択でもエラーにならず「次へ：あわせて行うこと」へ進める', async () => {
    await act(async () => {
      root.render(<Editor ruleId="rule-1" />)
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 20))
    })
    const nextBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('次へ：あわせて行うこと'))
    expect(nextBtn).toBeTruthy()
    await act(async () => {
      nextBtn!.click()
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(document.body.textContent).not.toContain('実際に配信するシナリオを決めてください。')
    expect(window.location.search).toContain('step=actions')
  })
})
