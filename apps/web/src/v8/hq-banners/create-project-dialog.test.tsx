// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { CreateProjectDialogV8 } from './dialogs'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
afterEach(cleanup)

test('作成窓は入力を本文幅へ渡し、名前必須・説明・Enterの保存を保つ', () => {
  const submit = vi.fn(), cancel = vi.fn()
  render(<CreateProjectDialogV8 open busy={false} onSubmit={submit} onCancel={cancel} />)
  const dialog = screen.getByRole('dialog', { name: 'プロジェクトを作る' })
  expect(dialog.querySelector('[data-content-layout="form"]')).toBeTruthy()
  /* 押せる保存（2026-12-11 オーナー決定の案 A）：名前が空でも押せ、押すと作らずに名前の欄を赤くして移る。 */
  expect((screen.getByRole('button', { name: '作って開く' }) as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '作って開く' }))
  expect(submit).not.toHaveBeenCalled()
  expect(document.querySelector('[role="alert"][data-missing-input]')?.textContent).toBe('保存できません。プロジェクト名を入れてください。')
  /* 名前が足りない時は欄の赤字だけで知らせ、窓の「失敗」の帯（送る時の誤り・通信の失敗用）は出さない（同じ文を3か所に重ねない）。 */
  expect(screen.getAllByText('プロジェクト名を入力してください')).toHaveLength(1)
  expect(dialog.querySelector('[data-notice-status-word]')).toBeNull()
  expect(dialog.textContent).not.toContain('失敗：')
  expect(screen.getByRole('textbox', { name: /プロジェクト名/ }).getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(screen.getByRole('textbox', { name: /プロジェクト名/ }), { target: { value: ' 春のご案内 ' } })
  fireEvent.change(screen.getByRole('textbox', { name: /説明/ }), { target: { value: ' 予約のお知らせ ' } })
  fireEvent.submit(dialog.querySelector('form')!)
  expect(submit).toHaveBeenCalledWith({ name: '春のご案内', description: '予約のお知らせ' })
  expect(cancel).not.toHaveBeenCalled()
})

test('作成窓：名前が空のまま押すと名前の欄へ移る', async () => {
  const submit = vi.fn()
  render(<CreateProjectDialogV8 open busy={false} onSubmit={submit} onCancel={vi.fn()} />)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
  /* 説明の欄に居る状態から押す（開いた直後の名前の欄の焦点と見分けるため）。 */
  screen.getByRole('textbox', { name: /説明/ }).focus()
  fireEvent.click(screen.getByRole('button', { name: '作って開く' }))
  expect(document.querySelector('[role="alert"][data-missing-input]')?.textContent).toBe('保存できません。プロジェクト名を入れてください。')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /プロジェクト名/ })))
  expect(submit).not.toHaveBeenCalled()
})
