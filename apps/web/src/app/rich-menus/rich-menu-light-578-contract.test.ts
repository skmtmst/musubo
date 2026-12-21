// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isGroupResponse } from '../../v8/rich-menus/new/create-draft'
import { ApiError } from '@/lib/api'
import { SIZE_LABEL } from '../../v8/rich-menus/new/create-options'
import { imageUploadErrorText } from '../../v8/rich-menus/new/image-upload-error'
import { unpublishWarningText } from '../../v8/rich-menus/errors'

const apiMock = vi.hoisted(() => ({
  tagsList: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: apiMock.tagsList },
    },
  }
})

import { ApplyToTagModal } from '@/components/rich-menus/apply-to-tag-modal'

const EDIT = readFileSync(join(__dirname, '../../v8/rich-menus/new/create.tsx'), 'utf8')
const UNPUBLISH = readFileSync(join(__dirname, '../../v8/rich-menu-edit/detail.tsx'), 'utf8')
  + readFileSync(join(__dirname, '../../v8/rich-menus/errors.ts'), 'utf8')
const CONNECTIONS = readFileSync(join(__dirname, '../../v8/rich-menus/connections.tsx'), 'utf8')
const CANVAS = readFileSync(join(__dirname, '../../components/rich-menus/canvas-editor.tsx'), 'utf8')

beforeEach(() => {
  apiMock.tagsList.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('リッチメニューの型安全・エラー文言・タグ取得失敗復旧', () => {
  it('取得結果を as で断定せず、形を確かめる', () => {
    expect(isGroupResponse({ id: 'menu', name: '案内', pages: [] })).toBe(true)
    for (const value of [null, {}, { id: 1, name: '案内', pages: [] }, { id: 'menu', name: '案内', pages: null }]) {
      expect(isGroupResponse(value)).toBe(false)
    }
    const loadEdit = EDIT.slice(EDIT.indexOf('const loadEditGroup'), EDIT.indexOf('/* ---------- 下書きの作成・保存'))
    expect(loadEdit).not.toContain('res.data as Group')
    expect(CONNECTIONS).not.toContain('response.data as RichMenuGroup')
  })

  it('canvas の ref・event を非null断言と as で扱わない', () => {
    expect(CANVAS).not.toContain('canvasRef.current!')
    expect(CANVAS).not.toContain('e.target as HTMLElement')
  })

  it('画像エラーの英語原文をそのまま出さない', () => {
    expect(imageUploadErrorText(new ApiError(400, 'exceeds 1MB limit'))).toContain('1MB以下の画像を選んでください')
    expect(imageUploadErrorText(new ApiError(400, 'dimensions mismatch'))).toBe(`画像の大きさが合いません。${SIZE_LABEL.large}（大）か${SIZE_LABEL.compact}（小）の画像を選んでください。`)
    expect(imageUploadErrorText(new ApiError(400, 'unrecognized image format'))).toBe('画像の形式はPNGかJPEGにしてください。')
    expect(imageUploadErrorText(new Error('internal server detail'))).toBe('画像を読み込めませんでした。もう一度お試しください。')
  })

  it('取り下げの部分的失敗を日本語の定型文に写す', () => {
    expect(unpublishWarningText('delete alias richmenu-alias-1 failed')).toBe('切り替え設定の一部を取り下げきれていません')
    expect(UNPUBLISH).not.toContain('warnings.join(')
  })

  it('タグ取得の失敗時はタグ絞り込みを無効のまま止め、取得成功時は選択できる', async () => {
    apiMock.tagsList.mockRejectedValueOnce(new Error('network'))
    render(React.createElement(ApplyToTagModal, { groupId: 'g1', groupName: '春メニュー', onClose: vi.fn() }))
    await waitFor(() => expect(apiMock.tagsList).toHaveBeenCalledTimes(1))
    const tagRadio = screen.getByRole('radio', { name: /タグで絞り込んで適用/ }) as HTMLInputElement
    expect(tagRadio.disabled).toBe(true)
    cleanup()

    apiMock.tagsList.mockResolvedValueOnce({ success: true, data: [{ id: 't1', name: 'VIP', color: '#087a3e' }] })
    render(React.createElement(ApplyToTagModal, { groupId: 'g1', groupName: '春メニュー', onClose: vi.fn() }))
    await waitFor(() => expect((screen.getByRole('radio', { name: /タグで絞り込んで適用/ }) as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('radio', { name: /タグで絞り込んで適用/ }))
    expect(await screen.findByText('VIP')).toBeTruthy()
  })
})
