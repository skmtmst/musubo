// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { resolve } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeleteTagDialog } from '@/components/friend-fields/tags-page-v4'
import { createResponseGate } from '@/lib/latest-request'

const root = resolve(process.cwd(), 'src')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

const tagsList = () => read('v8/tags/tags-tab.tsx') + read('v8/tags/list.tsx') + read('components/friend-fields/tags-page-v4.tsx')
const tagEditor = () => read('v8/tag-edit/edit-form.tsx') + read('components/friend-fields/tag-editor-v4.tsx') + read('components/shared/action-list.tsx') + read('components/friend-fields/linked-action-list.tsx')
const fieldList = () => read('v8/tags/fields-tab.tsx') + read('components/friend-fields/field-list.tsx')
const markList = () => read('v8/tags/marks-tab.tsx') + read('components/friend-fields/mark-list.tsx')

vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: {
        ...actual.api.tags,
        dependencies: vi.fn(async () => ({
          success: true,
          data: {
            friendCount: 5,
            referenceCounts: { broadcasts: 1, scenarios: 0, autoReplies: 0, forms: 0, savedSearches: 0, richMenus: 0, automations: 0, affiliateOffers: 0 },
            mileageImpact: { configured: false, self: 0, referrer: 0, multiplier: null },
            linkedActions: [],
          },
        })),
      },
    },
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('タグ・属性画面の禁止パターン監視と実描画契約', () => {
  it('使用中タグの確認ダイアログは共通Dialogで開き、履歴を残して保管する案内を出す', async () => {
    render(React.createElement(DeleteTagDialog, {
      tag: { id: 't-1', name: 'VIP会員', friendCount: 5, status: 'active' } as never,
      accountId: 'acc-1',
      onClose: () => {},
      onConfirm: async () => {},
      busy: false,
      error: '',
    }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('VIP会員')
    expect(dialog.textContent).toContain('保管')
    expect(tagsList()).not.toContain('max-w-[670px] -translate-y-5')
    expect(tagsList()).not.toContain('api.tags.delete(tag.id)')
  })

  it('対応マーク・編集・一覧・CSV・移行に禁止パターンを戻さない', () => {
    const editor = tagEditor()
    expect(editor).not.toContain('max-w-[670px] -translate-y-7')
    expect(editor).not.toContain('text-[32px] font-bold tracking-tight')
    expect(editor).not.toContain('友だちを分類するタグを作ります。タグが付いた瞬間の連動')
    expect(editor).not.toContain("id: 'sample-1'")
    expect(markList()).not.toContain('対応マークが未設定へ戻ります')

    const list = tagsList()
    expect(list).not.toContain("'前へ'")
    expect(list).not.toContain('並び替えを終了')
    expect(list).not.toContain('min-w-[1180px]')
    expect(list).not.toMatch(/参照<\/dt><dd[^>]*>3件/)
    expect(list).not.toContain('<FolderSelect')
    expect(list).not.toMatch(/\$\{stats\.tags\.unused\}/)
    expect(list).not.toMatch(/value:\s*stats\.tags\.unused/)
    expect(list).not.toContain('TagWithCleanup')
    expect(list).not.toContain('CSVで出力')

    for (const source of [fieldList(), markList()]) {
      expect(source).not.toMatch(/min-w-\[/)
      expect(source).not.toContain('overflow-x-auto')
    }
    // table-layout: fixed は happy-dom で計算不可のため CSS を確認する。
    expect(read('v8/tags/list.module.css')).toContain('table-layout: fixed')

    const create = read('app/tags/fields/new/page.tsx')
    const migrate = read('app/tags/fields/migrate/page.tsx')
    expect(migrate).not.toContain('dry-run')
    expect(create).not.toContain("import Header from '@/components/layout/header'")
    expect(migrate).not.toContain("import Header from '@/components/layout/header'")

    expect(fieldList()).not.toContain('disabled={(field.usageCount ?? 0) > 0}')
    expect(read('components/friend-fields/tag-csv-import-dialog.tsx')).not.toContain('<Th>フォルダ</Th><Th>入らなかった理由</Th>')

    const editSource = read('components/friend-fields/edit-tag-page-v4.tsx') + read('v8/tag-edit/edit.tsx')
    expect(editSource).not.toMatch(/参照<\/dt><dd[^>]*>3件/)
    expect(editSource).not.toMatch(/自動付与の参照<\/dt><dd[^>]*>1件/)

    for (const source of [
      read('components/friend-fields/tags-page-v4.tsx'),
      read('components/friend-fields/tag-editor-v4.tsx'),
      read('components/friend-fields/edit-tag-page-v4.tsx'),
      fieldList(),
      markList(),
      read('v8/tags/searches-tab.tsx') + read('components/friend-fields/saved-search-list.tsx'),
    ]) {
      expect(source).not.toMatch(/\bconfirm\s*\(/)
    }

    const gate = createResponseGate()
    const first = gate.begin()
    const second = gate.begin()
    expect(gate.current(first)).toBe(false)
    expect(gate.current(second)).toBe(true)
  })
})
