// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    tab: 'tags' as 'tags' | 'fields' | 'marks',
    calls: Object.fromEntries(
      ['context', 'list', 'listByKind', 'kindCounts', 'accounts', 'get', 'create', 'update', 'remove', 'duplicate', 'preflight', 'distribute', 'result', 'messageReferences', 'folderList', 'deleteImage', 'uploadRichMessageImage', 'uploadImage', 'listStats', 'versions', 'receivedVersions', 'compareVersions', 'restoreVersion'].map((key) => [key, vi.fn()]),
    ),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/form-submissions',
}))
vi.mock('@/lib/staff-role', () => ({ useTenantWideAccess: () => true, useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [], selectedAccountId: null, selectedAccount: null, setSelectedAccountId: vi.fn(), loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/auto-replies/inline-action-list', () => ({
  useActionOptions: () => ({ tags: [], scenarios: [], templates: [], forms: [], reminders: [], richMenus: [] }),
}))
vi.mock('./attribute-tabs', async (original) => ({
  ...(await original<typeof import('./attribute-tabs')>()),
  useAttributeTab: () => ({ tab: fx.tab, select: vi.fn() }),
}))
vi.mock('./attributes', () => ({
  default: () => <div data-testid="hq-attributes">属性タブ</div>,
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: vi.fn(async () => ({ success: true, data: [] })) },
      lineAccountFolders: { ...actual.api.lineAccountFolders, list: vi.fn(async () => ({ success: true, data: { folders: [] } })) },
    },
  }
})
vi.mock('@/lib/hq-templates-api', async (original) => ({
  ...(await original<typeof import('@/lib/hq-templates-api')>()),
  TEMPLATE_TYPES: ['tag', 'template', 'rich_menu', 'form', 'scenario'],
  hqTemplatesApi: { ...fx.calls, folders: { list: fx.calls.folderList } },
}))

import { getPageAction } from '@/test-utils/page-action'
import HqTemplatesV8 from './console'
import type { FormDefinition } from '@/lib/hq-templates-api'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const formDefinition: FormDefinition = {
  schemaVersion: 1,
  form: {
    name: '来店アンケート',
    description: null,
    fields: [{ name: 'purpose', label: 'ご来店の目的', type: 'text', required: false }],
    layout: {
      version: 2,
      header: [],
      sections: [{ id: 's1', name: 'ご来店について', blocks: [{ id: 'b1', kind: 'input', type: 'text', name: 'purpose', label: 'ご来店の目的', required: false }] }],
      options: {},
    },
    on_submit_tag_id: null,
    on_submit_scenario_id: null,
    save_to_metadata: true,
  },
}
const formRow = {
  id: 'form-1',
  name: '来店アンケート',
  description: '',
  template_type: 'form',
  folder_id: null,
  revision: 3,
  updated_at: '2026-10-31T00:00:00Z',
  content_summary: '質問1',
  distributed_account_count: 0,
  distributed_account_names: [],
  distributed_account_more: 0,
}

beforeEach(() => {
  Object.values(fx.calls).forEach((mock) => mock.mockReset())
  fx.tab = 'tags'
  window.history.replaceState(null, '', '/hq/form-submissions')
  window.sessionStorage.clear()
  fx.calls.context.mockResolvedValue({ tenantId: 'tenant-a', actorId: 'owner' })
  fx.calls.list.mockResolvedValue([formRow])
  fx.calls.listByKind.mockResolvedValue([formRow])
  fx.calls.kindCounts.mockResolvedValue({ message: 0, carousel: 0, rich_message: 0, question: 0, coupon: 0, research: 0 })
  fx.calls.accounts.mockResolvedValue([])
  fx.calls.folderList.mockResolvedValue([])
  fx.calls.messageReferences.mockResolvedValue([])
  fx.calls.listStats.mockResolvedValue({ thisMonthSentCount: 0, outdatedTemplateCount: 0 })
  fx.calls.versions.mockResolvedValue([])
  fx.calls.receivedVersions.mockResolvedValue([])
  fx.calls.get.mockResolvedValue({ template: formRow, definition: formDefinition })
})

afterEach(() => {
  cleanup()
})

describe('HqTemplatesV8 親の早期 return 境界をまたぐ FormEditV8（host 保存）のロック保持', () => {
  it('統括フォームの保存通信中に HqTemplatesV8 の早期 return（type=tag & tab=fields）を挟んで再マウントされても update を2回呼ばない', async () => {
    const holdUpdate = deferred<{ template: typeof formRow; definition: FormDefinition }>()
    fx.calls.update.mockReturnValue(holdUpdate.promise)

    const view = render(<HqTemplatesV8 type="form" />)
    fireEvent.click((await screen.findByRole('link', { name: '来店アンケート' })).closest('tr')!)
    await screen.findByDisplayValue('来店アンケート')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    await waitFor(() => expect(fx.calls.update).toHaveBeenCalledTimes(1))

    // console.tsx:107 の早期 return を通して HqTemplatesBody / FormEditV8 をアンマウントし、再び form へ戻す
    fx.tab = 'fields'
    view.rerender(<HqTemplatesV8 type="tag" />)
    expect(screen.getByTestId('hq-attributes')).toBeTruthy()

    fx.tab = 'tags'
    view.rerender(<HqTemplatesV8 type="form" />)
    fireEvent.click((await screen.findByRole('link', { name: '来店アンケート' })).closest('tr')!)
    await screen.findByDisplayValue('来店アンケート')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    expect(fx.calls.update).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdate.resolve({ template: { ...formRow, revision: 4 }, definition: formDefinition })
      await Promise.resolve()
    })
  })
})
