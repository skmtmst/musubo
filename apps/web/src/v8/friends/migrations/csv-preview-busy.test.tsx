// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

const model = vi.hoisted(() => ({
  previewImport: vi.fn(),
  busy: false,
  file: new File(['uid,display_name\nU1,山田'], 'friends.csv', { type: 'text/csv' }) as File | null,
}))

vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/friends/migrations',
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('./use-friend-migrations', () => ({
  MANAGE_FORBIDDEN: '管理者だけが操作できます',
  JOB_STATUS_LABELS: { completed: '反映ずみ' },
  formatImportBytes: () => '28 B',
  useFriendMigrations: () => ({
    status: 'ready',
    summary: null,
    file: model.file,
    rows: [{ uid: 'U1', display_name: '山田' }],
    importId: null,
    message: '',
    exportResult: null,
    busy: model.busy,
    downloadId: null,
    jobs: [],
    accounts: [],
    columns: ['basic'],
    accountId: 'acc',
    manageLocked: false,
    downloadExport: vi.fn(),
    setAccountId: vi.fn(),
    toggleColumn: vi.fn(),
    createExport: vi.fn(),
    onPickFile: vi.fn(),
    previewImport: model.previewImport,
    cancelImport: vi.fn(),
    executeImport: vi.fn(),
    load: vi.fn(),
  }),
}))

import CsvMigrationsV8 from './csv'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

beforeEach(() => {
  rememberStaffIdentity({ id: 'owner', role: 'owner' } as StaffMember)
  model.previewImport.mockReset()
  model.busy = false
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
})

it('友だちCSV取り込みの「まず確認だけする」は処理中にスピナー（確認中…）を出し、左カードの「書き出しを作る」を誤って回転させず、完了で戻る', async () => {
  const pending = deferred<void>()
  model.previewImport.mockImplementationOnce(() => {
    model.busy = true
    return pending.promise.finally(() => {
      model.busy = false
    })
  })

  const { rerender } = render(<CsvMigrationsV8 />)
  const previewBtn = screen.getByRole('button', { name: 'まず確認だけする' }) as HTMLButtonElement

  fireEvent.click(previewBtn)
  fireEvent.click(previewBtn)
  rerender(<CsvMigrationsV8 />)

  const exportBtn = screen.getByRole('button', { name: '書き出しを作る' }) as HTMLButtonElement
  expect(model.previewImport).toHaveBeenCalledTimes(1)
  expect(previewBtn.getAttribute('aria-busy')).toBe('true')
  expect(previewBtn.textContent).toContain('確認中…')
  expect(previewBtn.querySelector('svg')).toBeTruthy()
  expect(exportBtn.getAttribute('aria-busy')).toBeNull()
  expect(exportBtn.disabled).toBe(true)

  await act(async () => {
    pending.resolve()
  })
  rerender(<CsvMigrationsV8 />)

  await waitFor(() => expect(previewBtn.getAttribute('aria-busy')).toBeNull())
  expect(previewBtn.textContent).toContain('まず確認だけする')
  expect(previewBtn.disabled).toBe(false)
})
