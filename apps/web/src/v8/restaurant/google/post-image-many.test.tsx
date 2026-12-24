// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@line-crm/shared'
import { PostMediaPickerDialog } from './post-media-picker-dialog'
import { PostImageRow } from './post-extra-images'

const fixture = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('@/lib/api', () => ({
  api: { media: { list: fixture.list, contentUrl: (id: string) => `https://example.test/${id}` } },
  ApiError: class ApiError extends Error {},
}))
const media = (id: string): MediaItem => ({ id, lineAccountId: 'account-1', folderId: null, kind: 'image', filename: `${id}.jpg`, mimeType: 'image/jpeg', sizeBytes: 1, width: 1, height: 1, durationMs: null, url: '', uploadedBy: null, createdAt: '2026-12-24T00:00:00Z' })

beforeEach(() => { fixture.list.mockReset(); fixture.list.mockResolvedValue({ success: true, data: { items: ['a', 'b', 'c'].map(media), total: 3, limit: 20, offset: 0 } }) })
afterEach(() => cleanup())
const tile = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement

describe('2枚目からの画像をまとめて選ぶ', () => {
  it('押した順に足し、残りの枚数を超えて選べない。選び直せる', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined)
    const onSelect = vi.fn()
    render(<PostMediaPickerDialog target="instagram" accountId="account-1" onClose={vi.fn()} onSelect={onSelect} many={{ max: 2, onAdd }} />)
    await screen.findByText('c.jpg')
    expect(tile(/^追加する$/).disabled).toBe(true)
    fireEvent.click(tile(/^c\.jpg/))
    fireEvent.click(tile(/^a\.jpg/))
    expect(screen.getByText('2 / 2枚を選択中')).toBeTruthy()
    expect(tile(/^b\.jpg/).disabled).toBe(true)
    fireEvent.click(tile(/^c\.jpg/))
    fireEvent.click(tile(/^b\.jpg/))
    fireEvent.click(tile(/^2枚を追加する$/))
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1))
    expect(onAdd.mock.calls[0][0].map((item: MediaItem) => item.id)).toEqual(['a', 'b'])
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('1枚目を選ぶ時は、今までどおり押した画像がそのまま決まる', async () => {
    const onSelect = vi.fn().mockResolvedValue(undefined)
    render(<PostMediaPickerDialog target="google" accountId="account-1" onClose={vi.fn()} onSelect={onSelect} />)
    await screen.findByText('b.jpg')
    fireEvent.click(tile(/^b\.jpg/))
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' })))
    expect(screen.queryByRole('button', { name: /追加する/ })).toBeNull()
  })

  it('足している間は、何枚目かを出す', () => {
    render(<PostImageRow images={[{ id: '1', url: 'x', filename: null }]} instagram busy adding={{ done: 2, total: 9 }} onAddFile={vi.fn()} onMediaPick={vi.fn()} selected={null} onSelect={vi.fn()} onRemove={vi.fn()} onReorder={vi.fn()} />)
    expect(screen.getByRole('status').textContent).toBe('9枚を追加しています（3 / 9）')
  })
})
