// @vitest-environment happy-dom
import { getPageAction } from '@/test-utils/page-action'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyLayout, type FormLayout } from '@line-crm/shared'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const nav = vi.hoisted(() => ({ query: 'id=form-a', push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }))
const account = vi.hoisted(() => ({ id: 'acc-1' }))
const formsGet = vi.hoisted(() => vi.fn())
const formsUpdate = vi.hoisted(() => vi.fn())

vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/form-submissions/edit',
  useSearchParams: () => new URLSearchParams(nav.query),
  useParams: () => ({}),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a>,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: account.id, selectedAccount: { id: account.id, name: '本店', liffId: 'liff-1' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {}, usePageChrome: () => ({ title: '' }) }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api/helpers/gap2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/helpers/gap2')>()
  return { ...actual, formRoutingApi: { ...actual.formRoutingApi, targets: vi.fn(async () => ({ data: { menus: [], staff: [], groups: [] } })) } }
})
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const emptyList = async () => ({ success: true, data: [] as never[] })
  return {
    ...actual,
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    bookingApi: {
      ...actual.bookingApi,
      listMenus: vi.fn(async () => ({ menus: [] })),
      listMenuStaff: vi.fn(async () => ({ staff: [] })),
    },
    api: {
      ...actual.api,
      forms: { ...actual.api.forms, get: formsGet, update: formsUpdate },
      staff: { ...actual.api.staff, me: vi.fn(async () => ({ success: true, data: { role: 'owner', readOnly: false } })) },
      friendFields: { ...actual.api.friendFields, list: emptyList },
      scenarios: { ...actual.api.scenarios, list: emptyList },
      reminders: { ...actual.api.reminders, list: emptyList },
      templates: { ...actual.api.templates, list: emptyList },
    },
  }
})

import FormEditV8 from './edit'
import { EMPTY_REFS } from '@/components/forms/form-refs'
import type { FormEditHost } from './host'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleLayout: FormLayout = (() => {
  const base = emptyLayout()
  base.sections = [
    {
      id: 'sec-1',
      name: '基本',
      blocks: [{ id: 'blk-1', kind: 'input', type: 'text', label: 'お名前', name: 'customer_name', required: true }],
    },
  ]
  return base
})()

beforeEach(() => {
  vi.clearAllMocks()
  nav.query = 'id=form-a'
  account.id = 'acc-1'
})

afterEach(() => {
  cleanup()
})

describe('回答フォーム編集の対象切替時の対象別ロック保持', () => {
  it('統括埋め込みモードで保存通信中に店を切り替えて元の店へ戻しても通信完了まで同じ対象へ二重保存しない', async () => {
    const holdSave = deferred<boolean>()
    const onSave = vi.fn(() => holdSave.promise)
    const host: FormEditHost = {
      accountName: '統括',
      statusLine: '下書き',
      initial: { name: '共通フォーム', description: '', layout: sampleLayout, onSubmitTagId: '' },
      refs: EMPTY_REFS,
      onSave,
      onCancel: vi.fn(),
    }

    const view = render(<FormEditV8 host={host} />)
    await screen.findByDisplayValue('共通フォーム')

    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))

    account.id = 'acc-2'
    view.rerender(<FormEditV8 host={host} />)
    account.id = 'acc-1'
    view.rerender(<FormEditV8 host={host} />)

    fireEvent.click(getPageAction({ name: '保存して配る' }))
    expect(onSave).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve(true)
      await Promise.resolve()
    })
  })

  it('通常モードのフォーム保存通信中に店A→店B→店Aと切り替えてPageResourceScopeが張り直されても通信完了まで二重保存しない', async () => {
    const holdUpdate = deferred<{ success: boolean; data: { id: string } }>()
    formsGet.mockImplementation(async () => ({
      success: true,
      data: {
        id: 'form-a',
        lineAccountId: account.id,
        name: account.id === 'acc-1' ? '来店アンケート' : 'B店アンケート',
        description: '',
        layout: sampleLayout,
        isActive: false,
        contentRevision: 1,
        publishedVersionId: null,
        onSubmitTagId: null,
        ogTitle: null,
        ogDescription: null,
        ogImageUrl: null,
      },
    }))
    formsUpdate.mockReturnValue(holdUpdate.promise)

    const view = render(<FormEditV8 />)
    await screen.findByDisplayValue('来店アンケート')
    fireEvent.change(screen.getByDisplayValue('来店アンケート'), { target: { value: '来店アンケート改' } })
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    await waitFor(() => expect(formsUpdate).toHaveBeenCalledTimes(1))

    account.id = 'acc-2'
    view.rerender(<FormEditV8 />)
    await screen.findByDisplayValue('B店アンケート')

    account.id = 'acc-1'
    view.rerender(<FormEditV8 />)
    await screen.findByDisplayValue('来店アンケート')
    fireEvent.change(screen.getByDisplayValue('来店アンケート'), { target: { value: '来店アンケート改2' } })
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    expect(formsUpdate).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdate.resolve({ success: true, data: { id: 'form-a' } })
      await Promise.resolve()
    })
  })
})
