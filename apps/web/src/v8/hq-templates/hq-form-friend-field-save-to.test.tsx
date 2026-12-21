// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FormDefinition } from '@/lib/hq-templates-api'

const calls = vi.hoisted(() =>
  Object.fromEntries(
    [
      'context', 'list', 'listByKind', 'kindCounts', 'accounts', 'get', 'create', 'update',
      'remove', 'duplicate', 'preflight', 'distribute', 'result', 'messageReferences',
      'folderList', 'deleteImage', 'uploadRichMessageImage', 'uploadImage', 'listStats',
      'versions', 'receivedVersions', 'compareVersions', 'restoreVersion',
    ].map((key) => [key, vi.fn()]),
  ),
)

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: {
        ...actual.api.lineAccounts,
        list: vi.fn(async () => ({ success: true, data: [{ id: 'a-1', name: '本店', folderId: null }] })),
      },
      lineAccountFolders: {
        ...actual.api.lineAccountFolders,
        list: vi.fn(async () => ({ success: true, data: { folders: [] } })),
      },
    },
  }
})
vi.mock('@/lib/hq-templates-api', async (original) => ({
  ...(await original<typeof import('@/lib/hq-templates-api')>()),
  TEMPLATE_TYPES: ['tag', 'template', 'rich_menu', 'form', 'scenario'],
  hqTemplatesApi: { ...calls, folders: { list: calls.folderList } },
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/form-submissions',
}))
vi.mock('@/lib/staff-role', () => ({
  useTenantWideAccess: () => true,
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    accounts: [],
    selectedAccountId: null,
    selectedAccount: null,
    setSelectedAccountId: vi.fn(),
    loading: false,
  }),
  useOptionalAccount: () => null,
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/components/auto-replies/inline-action-list', () => ({
  useActionOptions: () => ({ tags: [], scenarios: [], templates: [], forms: [], reminders: [], richMenus: [] }),
}))

import HqTemplatesV8 from './console'

const formDefinition: FormDefinition = {
  schemaVersion: 1,
  form: {
    name: '初回アンケート',
    description: null,
    fields: [{ name: 'pet_name', label: '愛犬のお名前は？', type: 'text', required: true }],
    layout: {
      version: 2,
      header: [],
      sections: [
        {
          id: 's1',
          name: '基本質問',
          blocks: [
            {
              id: 'b1',
              kind: 'input',
              type: 'text',
              name: 'pet_name',
              label: '愛犬のお名前は？',
              required: true,
            },
          ],
        },
      ],
      options: {},
    },
    on_submit_tag_id: null,
    on_submit_scenario_id: null,
    save_to_metadata: true,
  },
}

const formRow = {
  id: 'form-1',
  name: '初回アンケート',
  description: '',
  template_type: 'form' as const,
  folder_id: null,
  revision: 2,
  updated_at: '2026-10-31T00:00:00Z',
  content_summary: '質問 1',
  distributed_account_count: 0,
  distributed_account_names: [],
  distributed_account_more: 0,
}

const hqFieldRows = [
  {
    id: 'hqt_pet_name',
    name: '愛犬のお名前',
    description: null,
    template_type: 'friend_field' as const,
    folder_id: null,
    revision: 1,
    updated_at: '2026-10-31T00:00:00Z',
    manual_assignment_allowed: true,
  },
  {
    id: 'hqt_ec_next',
    name: '次回お届け予定日',
    description: null,
    template_type: 'friend_field' as const,
    folder_id: null,
    revision: 1,
    updated_at: '2026-10-31T00:00:00Z',
    manual_assignment_allowed: false,
  },
]

beforeEach(() => {
  Object.values(calls).forEach((mock) => mock.mockReset())
  HTMLElement.prototype.scrollIntoView = vi.fn()
  window.history.replaceState(null, '', '/hq/form-submissions')
  window.sessionStorage.clear()
  calls.context.mockResolvedValue({ tenantId: 'tenant-a', actorId: 'owner' })
  calls.list.mockImplementation(async (requestedType?: string) => {
    if (requestedType === 'form') return [formRow]
    if (requestedType === 'friend_field') return hqFieldRows
    return [formRow, ...hqFieldRows]
  })
  calls.accounts.mockResolvedValue([{ id: 'a-1', name: '本店' }])
  calls.folderList.mockResolvedValue([])
  calls.listStats.mockResolvedValue({ thisMonthSentCount: 0, outdatedTemplateCount: 0 })
  calls.versions.mockResolvedValue([])
  calls.receivedVersions.mockResolvedValue([])
  calls.get.mockResolvedValue({ template: formRow, definition: formDefinition })
  calls.update.mockImplementation(async (_id: string, input: { definition: FormDefinition }) => ({
    template: { ...formRow, revision: 3 },
    definition: input.definition,
  }))
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('統括の回答フォーム編集で統括の友だち情報欄を保存先に選ぶと field_ref:<definitionId> で保存し、EC正の項目は選べない', async () => {
  render(<HqTemplatesV8 type="form" />)

  fireEvent.click((await screen.findByRole('link', { name: '初回アンケート' })).closest('tr')!)
  const saveToTrigger = await screen.findByRole('button', { name: '答えを保存する先' })
  fireEvent.click(saveToTrigger)

  const dialog = await screen.findByRole('dialog', { name: /友だち情報欄を選ぶ/ })
  const ecOption = within(dialog).getByRole('radio', { name: /次回お届け予定日/ })
  expect((ecOption as HTMLButtonElement).disabled || ecOption.getAttribute('aria-disabled') === 'true').toBe(true)

  const petOption = within(dialog).getByRole('radio', { name: /愛犬のお名前/ })
  fireEvent.click(petOption)
  fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))

  await waitFor(() => expect(screen.queryByRole('dialog', { name: /友だち情報欄を選ぶ/ })).toBeNull())

  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  await waitFor(() => expect(calls.update).toHaveBeenCalledOnce())

  const updatedPayload = calls.update.mock.calls[0]?.[1] as { definition: FormDefinition }
  const firstBlock = updatedPayload.definition.form.layout?.sections[0]?.blocks[0]
  expect(firstBlock).toMatchObject({
    kind: 'input',
    destinations: { friendFieldIds: ['field_ref:hqt_pet_name'] },
  })
})
