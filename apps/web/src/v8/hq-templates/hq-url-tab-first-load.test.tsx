// @vitest-environment happy-dom
/*
 * URL でタブを指定して統括のタグの画面を直接開いた時、そのタブのひな形を最初の取得で読むことを、入口の画面から確かめる。
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useTenantWideAccess: () => true, useStaffRole: () => 'owner' }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ setSelectedAccountId: vi.fn(), accounts: [], selectedAccountId: null }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/hq/friend-attributes' }))
vi.mock('@/components/shell/page-chrome', async (original) => ({ ...(await original<typeof import('@/components/shell/page-chrome')>()), usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/lib/hq-templates-api', async (original) => {
  const actual = await original<typeof import('@/lib/hq-templates-api')>()
  return { ...actual, hqTemplatesApi: { ...actual.hqTemplatesApi, context: async () => ({ actorId: 'owner', tenantId: 'tenant' }), list: async () => [], accounts: async () => [], listStats: async () => null, folders: { ...actual.hqTemplatesApi.folders, list: async () => [] } } }
})
vi.mock('@/lib/hq-friend-attributes-api', () => ({ hqFriendAttributesApi: { list: mocks.list, get: mocks.get, listStats: async () => ({ totalTemplates: 1 }), folders: { list: async () => [] }, accounts: async () => [], receivedVersions: async () => [] } }))

import HqTemplatesV8 from './console'

const row = (type: 'friend_field' | 'mark', name: string) => ({ id: type, name, description: null, template_type: type, folder_id: null, revision: 1, updated_at: '2026-10-08' })
const details = {
  friend_field: { template: row('friend_field', '愛犬のお名前'), definition: { schemaVersion: 1, field: { name: '愛犬のお名前', fieldKey: 'dog_name', type: 'text', displayOrder: 0 }, folders: [] } },
  mark: { template: row('mark', '未対応'), definition: { schemaVersion: 1, mark: { name: '未対応', color: '#EF4B55', isDefault: true, displayOrder: 0 } } },
}

beforeEach(() => {
  mocks.list.mockReset().mockImplementation(async (type: keyof typeof details) => [details[type].template])
  mocks.get.mockReset().mockImplementation(async (id: keyof typeof details) => details[id])
})
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/') })

it.each([['fields', 'friend_field', '愛犬のお名前'], ['marks', 'mark', '未対応']])('?tab=%s を直接開くと、その種類だけを読んで実際のひな形を出す', async (tab, type, name) => {
  window.history.replaceState(null, '', `/hq/friend-attributes?tab=${tab}`)
  render(<HqTemplatesV8 type="tag" DefinitionEditor={() => null} />)
  expect((await screen.findAllByText(name)).length).toBeGreaterThan(0)
  expect([...new Set(mocks.list.mock.calls.map(([called]) => called))]).toEqual([type])
})
