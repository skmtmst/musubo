import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { querySupplementaryPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
vi.mock('@/lib/staff-role', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
/* 作る（id なし）は承認前の案 A（代表3画面だけ）：名前が空でも押せ、押すと作らずに欄を赤くして「保存できません」を出す。
 * 編集（id あり）の押せない形と理由は create-existing.test.tsx で守る。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string } & Record<string, unknown>) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a' }),
}))
vi.mock('@/lib/api', () => ({
  ApiError: class extends Error {},
  api: {
    scenarios: {
      create: vi.fn(async () => ({ success: true, data: { id: 'sc-new' } })),
      update: vi.fn(async () => ({ success: false })),
    },
    folders: {
      list: vi.fn(async () => ({ success: true, data: [] })),
    },
  },
}))

import ScenarioModePage from './page'
import { api } from '@/lib/api'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let scrolled: string[]

beforeEach(() => {
  vi.clearAllMocks()
  forgetSessionSnapshot()
  verifiedStaffRole('owner')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  scrolled = []
  ;(window.HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView =
    vi.fn(function (this: HTMLElement) {
      scrolled.push(this.tagName)
    })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

async function mount() {
  await act(async () => {
    root.render(<ScenarioModePage />)
  })
}

function nameInput(): HTMLInputElement {
  const input = host.querySelector("input[placeholder=\"例：友だち追加ウェルカム\"]") as HTMLInputElement
  expect(input, 'シナリオ名の入力欄が見つかりません').toBeTruthy()
  return input
}

describe('名前空欄の下書き保存', () => {
  it('作る時は名前が空でも押せ、押すと作らずに名前の欄を赤くして「保存できません」を出す', async () => {
    await mount()
    expect(nameInput().closest('[data-template-region="content"]')?.closest('[data-page-template="create"]')).toBeTruthy()
    const draft = ([...host.querySelectorAll('button')].find(el => el.textContent?.includes('あとで決める')) ?? querySupplementaryPageAction('あとで決める')) as HTMLButtonElement
    expect(draft).toBeTruthy()
    expect(draft.disabled).toBe(false)
    expect(draft.getAttribute('aria-disabled')).toBeNull()
    expect(draft.hasAttribute('data-permission-locked')).toBe(false)
    expect(draft.getAttribute('aria-description')).toBeNull()
    expect(host.querySelector('[data-shared-part="sticky-bar"] [role="status"]')).toBeNull()
    await act(async () => { draft.click() })
    expect(api.scenarios.create).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"][data-missing-input]')?.textContent).toBe('保存できません。シナリオ名を入力してください。')
    expect(nameInput().getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('#scenario-name-error')?.textContent).toBe('シナリオ名を入力してください')
  })

  it('名前を入れると「保存できません」と欄の理由が消えて保存できる', async () => {
    await mount()
    const draft = ([...host.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('あとで決める'),
    ) ?? querySupplementaryPageAction('あとで決める')) as HTMLButtonElement
    await act(async () => {
      draft.click()
    })
    const save = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('この方式で保存する'))!
    expect(save.disabled).toBe(false)
    expect(api.scenarios.create).not.toHaveBeenCalled()
    const input = nameInput()
    await act(async () => {
      // React の onChange を通すためネイティブ setter を使う。
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, '友だち追加ウェルカム')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    expect(host.querySelector('#scenario-name-error')).toBeNull()
    expect(host.querySelector('[data-missing-input]')).toBeNull()
    expect(save.disabled).toBe(false)
    expect(save.getAttribute('aria-description')).toBeNull()
    await act(async () => { save.click() })
    expect(api.scenarios.create).toHaveBeenCalledTimes(1)
  })
})
