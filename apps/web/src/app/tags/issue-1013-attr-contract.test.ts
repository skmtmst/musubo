// @vitest-environment happy-dom
import React from 'react'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createResponseGate } from '@/lib/latest-request'
import { isSavedSearchOpAllowed, isSavedSearchValueOptionalOp } from '@line-crm/shared'

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams('id=field-1'),
  fieldList: vi.fn(),
  fieldUpdate: vi.fn(),
  migrationPreview: vi.fn(),
  migrationExecute: vi.fn(),
  migrationRun: vi.fn(),
  marksList: vi.fn(),
  markCreate: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => mocks.params,
  usePathname: () => '/tags/fields/edit',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
const stableAccount = { selectedAccountId: 'acc-1', loading: false }
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccount,
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendFields: {
        ...actual.api.friendFields,
        list: mocks.fieldList,
        update: mocks.fieldUpdate,
        migrationPreview: mocks.migrationPreview,
        migrationExecute: mocks.migrationExecute,
        migrationRun: mocks.migrationRun,
      },
      supportMarks: {
        ...actual.api.supportMarks,
        list: mocks.marksList,
        create: mocks.markCreate,
        automationRules: vi.fn(async () => ({ success: true, data: [] })),
      },
      tags: { ...actual.api.tags, list: vi.fn(async () => ({ success: true, data: [] })) },
    },
  }
})

import FieldEditPage from './fields/edit/page'
import FieldMigratePage from './fields/migrate/page'
import MarkEditor from '@/v8/tags/mark-editor'

const root = resolve(__dirname, '..', '..')
// CSVダイアログのoverflow-yとmax-height上限はhappy-domで計算できないためCSSを直接検査する。
const CSV_CSS = readFileSync(join(root, 'components/friend-fields/tag-csv-import-dialog.module.css'), 'utf8')

beforeEach(() => {
  mocks.params = new URLSearchParams('id=field-1')
  mocks.fieldList.mockResolvedValue({
    success: true,
    data: [
      { id: 'field-1', name: 'ペット種別', fieldKey: 'pet_type', fieldType: 'text', isPii: false, ecPriority: false, defaultValue: '', options: [], version: 4 },
      { id: 'field-2', name: '移行先項目', fieldKey: 'pet_dest', fieldType: 'text', isPii: false, ecPriority: false, defaultValue: '', options: [], version: 1 },
    ],
  })
  mocks.fieldUpdate.mockResolvedValue({ success: true, data: {} })
  mocks.migrationPreview.mockResolvedValue({
    success: true,
    data: { previewToken: 'tok-mig-1', summary: { total: 3, convertible: 2, needsReview: 1, invalid: 0 }, rows: [] },
  })
  mocks.migrationExecute.mockResolvedValue({ success: true, data: { runId: 'run-1', status: 'completed', total: 3, processed: 3, failed: 0 } })
  mocks.migrationRun.mockResolvedValue({ success: true, data: { runId: 'run-1', status: 'completed', total: 3, processed: 3, failed: 0 } })
  mocks.marksList.mockResolvedValue({ success: true, data: [] })
  mocks.markCreate.mockResolvedValue({ success: true, data: { id: 'mk-1' } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('属性管理の世代管理・編集・マーク作成・移行・演算子契約', () => {
  it('createResponseGate は要求世代の照合と無効化を正しく行う', () => {
    const gate = createResponseGate()
    const t1 = gate.begin()
    expect(gate.current(t1)).toBe(true)
    const t2 = gate.begin()
    expect(gate.current(t1)).toBe(false)
    expect(gate.current(t2)).toBe(true)
    gate.invalidate()
    expect(gate.current(t2)).toBe(false)
  })

  it('情報欄編集画面はキー・種類を変更不可にし、版付きで更新APIを呼ぶ', async () => {
    expect(existsSync(resolve(root, 'app/tags/fields/edit/page.tsx'))).toBe(true)
    render(React.createElement(FieldEditPage))
    const nameInput = await screen.findByDisplayValue('ペット種別')
    expect(document.body.textContent).toContain('差し込みの名前（変えられません）')
    expect(document.body.textContent).toContain('種類は変えられません')
    const keyInput = screen.getByDisplayValue('pet_type') as HTMLInputElement
    expect(keyInput.readOnly).toBe(true)
    for (const label of ['項目名', '既定値', '個人情報として保護', 'EC側の値を正とする']) {
      expect(document.body.textContent).toContain(label)
    }
    fireEvent.change(nameInput, { target: { value: 'ペット種別改' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(mocks.fieldUpdate).toHaveBeenCalledWith('field-1', 'acc-1', expect.objectContaining({ version: 4, name: 'ペット種別改' })))
  })

  it('対応マーク新規作成は初期状態で自動ルールを無効にし、明示操作で開閉できる', async () => {
    render(React.createElement(MarkEditor))
    const addBtn = await screen.findByRole('button', { name: /きまりを作る/ })
    expect(document.body.textContent).not.toContain('このきまりを有効にして登録する')
    fireEvent.click(addBtn)
    expect(await screen.findByText(/このきまりを有効にして登録する/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /きまりを外す/ })).toBeTruthy()
  })

  it('項目移行は事前確認前に実行ボタンを出さず、演算子表とCSVダイアログCSS上限を保つ', async () => {
    render(React.createElement(FieldMigratePage))
    expect(await screen.findByRole('heading', { name: '移行の先' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '移行を実行する' })).toBeNull()

    for (const op of ['not_contains', 'gte', 'lte', 'exists', 'not_exists'] as const) {
      expect(isSavedSearchOpAllowed('field', op)).toBe(true)
    }
    expect(isSavedSearchValueOptionalOp('exists')).toBe(true)
    expect(isSavedSearchValueOptionalOp('not_exists')).toBe(true)

    expect(CSV_CSS).toContain('.body {')
    expect(CSV_CSS).toMatch(/\.body\s*\{[^}]*overflow-y:\s*auto/)
    for (const cls of ['selectPanel', 'previewPanel', 'partialPanel', 'successPanel']) {
      expect(CSV_CSS, `.${cls} に固定 height を置かない`).not.toMatch(new RegExp(`\\.${cls}\\s*\\{[^}]*(?:^|[\\s;{])height:`, 'm'))
      expect(CSV_CSS, `.${cls} は上限だけ決める`).toContain(`max-height: min(`)
    }
  })
})
