// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), api: { staff: { list: async () => ({ success: true, data: [] }) } } }))
import { EMPTY_STAFF, StaffEditModal } from './staff-edit-dialog'
afterEach(cleanup)

it('保存に失敗した時は理由と再試行が出て、入力を残して送り直せる', async () => {
  const onSave = vi.fn().mockRejectedValueOnce(new Error('保存失敗')).mockResolvedValueOnce(undefined)
  render(<StaffEditModal staff={{ ...EMPTY_STAFF, name: 'staff', display_name: '担当者' }} onSave={onSave} onClose={vi.fn()} />)
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('保存失敗'))
  expect((screen.getByRole('textbox', { name: /内部名/ }) as HTMLInputElement).value).toBe('staff')
  fireEvent.click(screen.getByRole('button', { name: 'もう一度', exact: true }))
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
  expect(onSave.mock.calls[1][0]).toEqual(onSave.mock.calls[0][0])
  expect(screen.queryByRole('alert')).toBeNull()
})

it('入力不足でも保存を押せ、保存せず必須の欄を赤枠にする', async () => {
  const onSave = vi.fn()
  render(<StaffEditModal staff={EMPTY_STAFF} onSave={onSave} onClose={vi.fn()} />)
  await act(async () => {})
  const save = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
  expect(save.disabled).toBe(false)
  fireEvent.click(save)
  expect(onSave).not.toHaveBeenCalled()
  expect(screen.getAllByRole('alert').some(node => node.textContent?.includes('保存できません'))).toBe(true)
  expect(screen.getByRole('textbox', { name: /内部名/ }).getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('textbox', { name: /^表示名/ }).getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(screen.getByRole('textbox', { name: /内部名/ }), { target: { value: 'staff' } })
  fireEvent.change(screen.getByRole('textbox', { name: /^表示名/ }), { target: { value: '担当者' } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
})
