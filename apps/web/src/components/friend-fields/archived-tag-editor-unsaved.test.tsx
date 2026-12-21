// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Tag } from '@line-crm/shared'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/tags/edit',
  useSearchParams: () => new URLSearchParams('id=tag-1'),
}))

const updateArchived = vi.fn()
vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  api: {
    tags: {
      updateArchivedNameAndDescription: (...args: unknown[]) => updateArchived(...args),
    },
  },
}))

import { ArchivedTagEditor } from './edit-tag-page-v4'

const ARCHIVED_TAG = {
  id: 'tag-1',
  name: '旧会員',
  description: '元の説明',
  status: 'archived',
  version: 2,
} as unknown as Tag

afterEach(() => { cleanup(); updateArchived.mockReset() })

describe('保管済みタグ編集の未保存確認', () => {
  it('名前を変えた後のキャンセルとリンク移動で確認を出し、保存後は確認なしで戻れる', async () => {
    const onCancel = vi.fn()
    const onSaved = vi.fn()
    updateArchived.mockResolvedValue({ success: true, data: { tag: { ...ARCHIVED_TAG, name: '旧会員（訂正）' }, replayed: false } })

    render(
      <>
        <a href="/tags">タグ一覧</a>
        <ArchivedTagEditor tag={ARCHIVED_TAG} accountId="acc-1" onCancel={onCancel} onSaved={onSaved} />
      </>,
    )

    const input = screen.getByLabelText('タグ名') as HTMLInputElement
    fireEvent.change(input, { target: { value: '旧会員（訂正）' } })

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(onCancel).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
    expect(input.value).toBe('旧会員（訂正）')

    fireEvent.click(screen.getByRole('link', { name: 'タグ一覧' }))
    expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))

    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    // 保存コールバック後、保存中の描画が解除されてから次の操作をする。
    await waitFor(() => expect((screen.getByRole('button', { name: 'キャンセル' }) as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
