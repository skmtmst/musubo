// @vitest-environment happy-dom
/* 流入のフォルダの窓：フォルダ名は必須の札。保存に失敗したら理由と次にすることを出し、入力は残す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, api: { ...actual.api, entryRouteGenres: apiMock } }
})

import { ApiError } from '@/lib/api'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import GenreDialog from './genre-dialog'

beforeEach(() => { document.documentElement.dataset.theme = 'v8'; vi.clearAllMocks() })
afterEach(() => { cleanup(); clearToastsForTest() })

async function saveAs(name: string) {
  render(<><GenreDialog genre={{ id: 'g1', name: '元の名前' } as never} onClose={vi.fn()} onSaved={vi.fn()} /><ToastHost /></>)
  const input = screen.getByLabelText('フォルダ名') as HTMLInputElement
  fireEvent.change(input, { target: { value: name } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
  return input
}

it('フォルダ名の札は「必須」', () => {
  render(<GenreDialog genre={null} onClose={vi.fn()} onSaved={vi.fn()} />)
  const dialog = screen.getByRole('dialog')
  expect(screen.getByLabelText('フォルダ名').getAttribute('aria-required')).toBe('true')
  expect(dialog.querySelector('[data-required-badge]')?.textContent).toBe('必須')
  expect(dialog.textContent).not.toContain('任意')
})

it('読めない理由で失敗したら、追跡番号と次にすることを出し、入力は残す', async () => {
  apiMock.update.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-3'))
  const input = await saveAs('春の流入')
  expect(await screen.findByText(/フォルダを保存できませんでした（状態 500）。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。続くときは、追跡番号 inc-3 を管理者に伝えてください。/)).toBeTruthy()
  expect(input.value).toBe('春の流入')
})

it('通信が届かなかったら、接続を確かめるよう出す', async () => {
  apiMock.update.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await saveAs('夏の流入')
  expect(await screen.findByText(/通信がつながりませんでした。接続を確かめて、もう一度保存してください。/)).toBeTruthy()
})

it('ほかの人が先に変えていたら、その理由を出す', async () => {
  apiMock.update.mockRejectedValueOnce(new ApiError(409, 'x', 'VERSION_CONFLICT'))
  await saveAs('秋の流入')
  expect(await screen.findByText(/ほかの人が先にこのフォルダを変更しました。/)).toBeTruthy()
})

it('同じ名前があれば、名前の欄に出す', async () => {
  apiMock.update.mockRejectedValueOnce(new ApiError(409, '同じ名前があります'))
  const input = await saveAs('冬の流入')
  expect(await screen.findByText('同じ名前のフォルダがあります。別の名前にしてください。')).toBeTruthy()
  expect(input.getAttribute('aria-invalid')).toBe('true')
})

it('成功でない応答の生の文（英語・内部の文）は出さず、理由と次にすることの文にする', async () => {
  apiMock.update.mockResolvedValueOnce({ success: false, error: 'D1_ERROR: internal boom' })
  const input = await saveAs('春の流入')
  expect(await screen.findByText(/フォルダを保存できませんでした。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('internal boom')
  expect(input.value).toBe('春の流入')
})
