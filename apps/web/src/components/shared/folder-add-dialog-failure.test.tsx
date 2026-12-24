// @vitest-environment happy-dom
/* フォルダを足す・直す共通の窓。成功でない応答の生の文は出さず、理由と次にすることの文にする。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, create: net.create } } }
})

import FolderAddDialog from './folder-add-dialog'

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('成功でない応答の生の文（英語・内部の文）は出さず、入力は残す', async () => {
  net.create.mockResolvedValueOnce({ success: false, error: 'D1_ERROR: internal boom' })
  render(<FolderAddDialog kind="form" accountId="a" onClose={() => {}} onAdded={() => {}} onReload={() => {}} />)
  const input = screen.getByLabelText('フォルダ名') as HTMLInputElement
  fireEvent.change(input, { target: { value: '春' } })
  await act(async () => { fireEvent.click(screen.getAllByRole('button').find((button) => button.textContent?.trim() === 'フォルダを追加')!) })
  expect(await screen.findByText(/フォルダを保存できませんでした。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('internal boom')
  expect(input.value).toBe('春')
})
