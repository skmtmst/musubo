// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HqAttributes from '@/v8/hq-templates/attributes'
import type { HqFriendAttributeDetail } from '@line-crm/shared'
import { suggestKey } from './field-model'

const VALID_KEY = /^[a-z][a-z0-9_]{0,31}$/
const RESERVED = new Set(['name', 'id', 'tag', 'tags', 'url', 'account', 'today'])

const mocks = vi.hoisted(() => ({
  role: 'owner',
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  folders: vi.fn(),
  stats: vi.fn(),
  accounts: vi.fn(),
  received: vi.fn(),
  preflight: vi.fn(),
  distribute: vi.fn(),
  result: vi.fn(),
  context: vi.fn(),
}))

vi.mock('@/lib/staff-role', () => ({
  useTenantWideAccess: () => ['owner', 'admin'].includes(mocks.role),
  useStaffRole: () => mocks.role,
  useStaffIdentity: () => ({ id: 'hq-owner' }),
  canManageRole: (role: string) => ['owner', 'admin'].includes(role),
}))
vi.mock('@/components/shared/use-permission-lock-reason', () => ({
  usePermissionLockReason: (allowed: boolean) => (allowed ? undefined : '統括の管理権限が必要です'),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/hq/friend-attributes',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/lib/hq-templates-api', () => ({ hqTemplatesApi: { context: mocks.context } }))
vi.mock('@/lib/hq-friend-attributes-api', () => ({
  hqFriendAttributesApi: {
    list: mocks.list,
    get: mocks.get,
    create: mocks.create,
    update: mocks.update,
    remove: mocks.remove,
    listStats: mocks.stats,
    folders: { list: mocks.folders, create: vi.fn(), update: vi.fn(), remove: vi.fn() },
    accounts: mocks.accounts,
    receivedVersions: mocks.received,
    preflight: mocks.preflight,
    distribute: mocks.distribute,
    result: mocks.result,
  },
}))
vi.mock('@/v8/hq-templates/distribution-accounts', () => ({
  ALL_ACCOUNTS: 'all',
  useDistributionFolders: () => ({ folders: [], membership: new Map(), failed: false }),
  distributionFolderRows: () => [],
  accountsInFolder: (rows: unknown[]) => rows,
  DistributionFolderPanel: () => null,
}))

const existingPetField: HqFriendAttributeDetail = {
  template: {
    id: 'field-existing',
    name: '愛犬のお名前',
    description: null,
    template_type: 'friend_field',
    folder_id: null,
    revision: 1,
    updated_at: '2026-10-08T00:00:00Z',
  },
  definition: {
    schemaVersion: 1,
    field: { name: '愛犬のお名前', fieldKey: 'pet_name', type: 'text', displayOrder: 0 },
    folders: [],
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  mocks.context.mockResolvedValue({ actorId: 'owner', tenantId: 'tenant' })
  mocks.folders.mockResolvedValue([])
  mocks.stats.mockResolvedValue({ totalTemplates: 1 })
  mocks.accounts.mockResolvedValue([{ id: 'a', name: '本店' }])
  mocks.received.mockResolvedValue([])
  mocks.list.mockResolvedValue([{ ...existingPetField.template, friend_count: 0 }])
  mocks.get.mockResolvedValue(existingPetField)
  mocks.create.mockResolvedValue(existingPetField)
})
afterEach(cleanup)

describe('日本語の項目名からの差し込み名候補生成', () => {
  it.each([
    ['愛犬のお名前', 'pet_name'],
    ['生年月日', 'birthday'],
    ['電話番号', 'phone_number'],
    ['メールアドレス', 'email'],
    ['ご来店の目的', 'visit_purpose'],
    ['ふりがな', 'furigana'],
    ['普段のごはん', 'usual_food'],
  ])('日本語の代表的な項目名「%s」から「%s」を生成する', (label, expected) => {
    const key = suggestKey(label)
    expect(key).toBe(expected)
    expect(VALID_KEY.test(key)).toBe(true)
    expect(RESERVED.has(key)).toBe(false)
  })

  it('ひらがな・カタカナ・未知の漢字・数字始まり・予約語でも有効な差し込み名を返す', () => {
    for (const label of ['お気に入りフード', 'ちょっと確認メモ', '既往歴', '飼育頭数', '2回目アンケート', '名前', 'タグ', 'name', 'url', 'today']) {
      const key = suggestKey(label)
      expect(VALID_KEY.test(key), `${label} -> ${key}`).toBe(true)
      expect(RESERVED.has(key), `${label} -> ${key}`).toBe(false)
    }
    expect(suggestKey('既往歴')).toBe(suggestKey('既往歴'))
    expect(suggestKey('既往歴')).not.toBe(suggestKey('飼育頭数'))
    expect(suggestKey('')).toBe('')
    expect(suggestKey('   ')).toBe('')
    expect(suggestKey('---！？---')).toBe('')
  })

  it('既存の差し込み名と重なる場合は連番を付け、32文字以内に収める', () => {
    expect(suggestKey('愛犬のお名前', ['pet_name'])).toBe('pet_name_2')
    expect(suggestKey('愛犬のお名前', ['pet_name', 'pet_name_2'])).toBe('pet_name_3')
    const longBase = 'a'.repeat(32)
    const disambiguated = suggestKey(longBase, [longBase])
    expect(disambiguated).toBe(`${'a'.repeat(30)}_2`)
    expect(VALID_KEY.test(disambiguated)).toBe(true)
  })

  it('統括の友だち情報欄作成画面で日本語の項目名を入れると重複を避けた差し込み名が自動で入り保存できる', async () => {
    render(<HqAttributes type="friend_field" tab="fields" onTab={vi.fn()} />)
    await screen.findByText('愛犬のお名前')
    fireEvent.click(screen.getAllByRole('button', { name: '情報欄のひな形を作る' })[0])

    const nameInput = screen.getByRole('textbox', { name: /項目名/ })
    const keyInput = screen.getByRole('textbox', { name: /差し込みの名前/ }) as HTMLInputElement

    fireEvent.change(nameInput, { target: { value: '愛犬のお名前' } })
    await waitFor(() => expect(keyInput.value).toBe('pet_name_2'))

    fireEvent.change(nameInput, { target: { value: '普段のごはん' } })
    expect(keyInput.value).toBe('usual_food')

    // 手で差し込み名を変えたあとは項目名を変えても上書きしない
    fireEvent.change(keyInput, { target: { value: 'custom_food_key' } })
    fireEvent.change(nameInput, { target: { value: '愛犬の体重' } })
    expect(keyInput.value).toBe('custom_food_key')

    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'friend_field',
          name: '愛犬の体重',
          definition: expect.objectContaining({
            field: expect.objectContaining({
              name: '愛犬の体重',
              fieldKey: 'custom_food_key',
            }),
          }),
        }),
        expect.any(String),
      ),
    )
  })
})
