// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountEmailAttachment } from '@line-crm/shared'
import { ApiError } from '@/lib/api'

const viewAttachment = vi.hoisted(() => vi.fn())
const replyApi = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      accountEmail: {
        ...actual.api.accountEmail,
        viewAttachment,
        reply: replyApi,
      },
    },
  }
})

import StoreEmailFiles from './store-email-files'
import {
  removeStoreEmailReply,
  sendStoreEmailReply,
  useStoreEmailDraft,
} from './use-store-email-draft'

const SAVE_FILE: AccountEmailAttachment = {
  id: 'file-save',
  filename: 'estimate.xlsx',
  contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  size: 4096,
  access: 'save',
  kept: false,
}

const VIEW_FILE: AccountEmailAttachment = {
  id: 'file-view',
  filename: 'menu.pdf',
  contentType: 'application/pdf',
  size: 8192,
  access: 'view',
  kept: false,
}

beforeEach(() => {
  viewAttachment.mockReset()
  replyApi.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('受信箱の店舗メール失敗理由の knownValue 変換', () => {
  it.each(['toString', 'constructor', 'valueOf'])(
    'StoreEmailFiles の保存・閲覧失敗で Object.prototype 名 (%s) のエラーコードが返っても共通フォールバック文を出す',
    async (protoCode) => {
      const onDownload = vi.fn(async () => {
        throw new ApiError(500, 'upstream_failed', protoCode)
      })
      viewAttachment.mockRejectedValueOnce(new ApiError(500, 'upstream_failed', protoCode))

      render(
        <StoreEmailFiles
          accountId="acc-1"
          files={[SAVE_FILE, VIEW_FILE]}
          disabled={false}
          canConnect={true}
          onDownload={onDownload}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: 'estimate.xlsx を保存する' }))
      const fallback = 'お店のメールから取り寄せられませんでした。時間をおいて、もう一度お試しください。'
      expect(await screen.findByText(fallback)).toBeTruthy()
      expect(document.body.textContent).not.toContain('function ')

      fireEvent.click(screen.getByRole('button', { name: 'menu.pdf を見る' }))
      const dialog = await screen.findByRole('dialog', { name: 'menu.pdf' })
      await waitFor(() => {
        expect(dialog.textContent).toContain(fallback)
      })
      expect(dialog.textContent).not.toContain('function ')
    },
  )

  it('StoreEmailFiles で既知コード FILE_GONE が返った時は専用の案内文を出す', async () => {
    const onDownload = vi.fn(async () => {
      throw new ApiError(404, 'not_found', 'FILE_GONE')
    })

    render(
      <StoreEmailFiles
        accountId="acc-1"
        files={[SAVE_FILE]}
        disabled={false}
        canConnect={true}
        onDownload={onDownload}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'estimate.xlsx を保存する' }))
    expect(
      await screen.findByText(
        'お店のメールに、このメールが見つかりません。お店のメールで消したか、別の場所に移した可能性があります。',
      ),
    ).toBeTruthy()
  })

  it('useStoreEmailDraft の返信拒否で Object.prototype 名のコードが返っても関数を埋め込まず日本語の失敗理由を出し、DAILY_LIMIT は専用文面を出す', async () => {
    const scope = 'test-known-value-scope'

    function DraftProbe() {
      const [draft] = useStoreEmailDraft(scope)
      return (
        <div>
          <output data-testid="draft-error">{String(draft.error)}</output>
          <output data-testid="draft-error-type">{typeof draft.error}</output>
          <span data-testid="reply-statuses">{draft.replies.map((r) => r.status).join(',')}</span>
        </div>
      )
    }

    render(<DraftProbe />)

    replyApi.mockRejectedValueOnce(new ApiError(400, '宛先を確認してください。', 'toString'))
    act(() => {
      sendStoreEmailReply({ scope, accountId: 'acc-1', threadId: 'th-1' }, 'ご確認お願いします')
    })

    await waitFor(() => {
      expect(screen.getByTestId('reply-statuses').textContent).toBe('failed')
    })
    expect(screen.getByTestId('draft-error-type').textContent).toBe('string')
    expect(screen.getByTestId('draft-error').textContent).not.toContain('function ')
    expect(screen.getByTestId('draft-error').textContent).toContain('宛先を確認してください。')

    replyApi.mockRejectedValueOnce(new ApiError(429, 'daily_limit', 'DAILY_LIMIT'))
    act(() => {
      sendStoreEmailReply({ scope, accountId: 'acc-1', threadId: 'th-1' }, '2通目の返信')
    })

    await waitFor(() => {
      expect(screen.getByTestId('draft-error').textContent).toBe(
        '今日はこのお店から200通送りました。明日からまた送れます。',
      )
    })

    // 後始末
    act(() => {
      for (const id of ['1', '2']) void id
    })
    void removeStoreEmailReply
  })
})
