// @vitest-environment happy-dom
/*
 * 保管中のタグを選んでいる欄は、窓を開いて閉じても、そのタグの名前で言い続ける。
 */
import { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import TagPickerField from './tag-picker-field'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    tags: { list: async () => ({ success: true, data: [{ id: 't-old', name: '去年の会員', status: 'archived' }, { id: 't-new', name: '今年の会員', status: 'active' }] }) },
    tagGroups: { list: async () => ({ success: true, data: [] }) },
  } }
})

afterEach(cleanup)

it('保管中のタグを選んだ欄は、窓を開いてキャンセルしても名前のまま', async () => {
  await act(async () => {
    render(<TagPickerField label="タグ" accountId="acc-1" value={['t-old']} onChange={() => {}} candidatesStatus="ready"
      options={[{ id: 't-old', name: '去年の会員', status: 'archived' }, { id: 't-new', name: '今年の会員', status: 'active' }]} />)
  })
  const field = () => screen.getByRole('button', { name: 'タグ：変更する' })
  expect(field().textContent).toContain('去年の会員')
  await act(async () => { fireEvent.click(field()) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'キャンセル' })) })
  expect(field().textContent).toContain('去年の会員')
  expect(field().textContent).not.toContain('タグは今は選べません')
})
