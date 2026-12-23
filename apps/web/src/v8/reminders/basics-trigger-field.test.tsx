// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({ fields: vi.fn() }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a' }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) }, friendFields: { ...actual.api.friendFields, list: fixture.fields } } }
})
import { EMPTY_BASICS, ReminderBasicsFormV8 } from './basics-form'
const onChange = vi.fn()
const show = () => render(<ReminderBasicsFormV8 value={{ ...EMPTY_BASICS, triggerType: 'friend_field', triggerFieldId: 'field-gone' }} onChange={onChange} appliedTemplateId={null} pendingFieldMatch={null}
  onRequestTemplate={() => {}} onFieldMatchHandled={() => {}} onFieldsReady={() => {}} onEventsReady={() => {}} />)
const button = () => document.querySelector('button[aria-label^="基準日に使う情報欄"]') as HTMLButtonElement
const field = () => button().closest('[data-entity-picker-field]') as HTMLElement
beforeEach(() => { onChange.mockReset(); fixture.fields.mockReset() })
afterEach(cleanup)

it('保存済みの情報欄を開いた時、読み込み中は赤くせず読み込み中と出す', async () => {
  fixture.fields.mockReturnValue(new Promise(() => {}))
  show()
  await act(async () => {})
  expect(field().textContent).toContain('読み込み中')
  expect(button().getAttribute('aria-invalid')).toBeNull()
})

it('読み込めなかった時は読み込めなかったと出し、選べない扱いにしない', async () => {
  fixture.fields.mockResolvedValue({ success: false, error: 'x' })
  show()
  await waitFor(() => expect(field().textContent).toContain('読み込めませんでした'))
  expect(button().getAttribute('aria-invalid')).toBeNull()
})

it('選んでいた情報欄が無くなった時は、今は選べないと赤く出し、値を消さない', async () => {
  fixture.fields.mockResolvedValue({ success: true, data: [{ id: 'field-birthday', name: '誕生日', type: 'date' }] })
  show()
  await waitFor(() => expect(field().textContent).toContain('今は選べません'))
  expect(button().getAttribute('aria-invalid')).toBe('true')
  expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ triggerFieldId: '' }))
})
