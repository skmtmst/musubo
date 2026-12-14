// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSupportEmailInboxQuery } from '@/v8/inbox-chat/support-email-query'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fixture = vi.hoisted(() => ({
  params: new URLSearchParams(),
  chatSend: vi.fn(),
  detailFail: false,
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => fixture.params,
  usePathname: () => '/chats',
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { emailInboxEnabled: true }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())

import ChatsPage from '@/app/chats/page'
import TemplatePicker from './template-picker'
import EmailThread from '@/components/support/email-thread'
import { api } from '@/lib/api'

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const at = '2026-10-01T01:00:00.000Z'

beforeEach(() => {
  fixture.params = new URLSearchParams()
  fixture.detailFail = false
  fixture.chatSend.mockReset()
  verifiedStaffRole('owner')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw, 'http://localhost')
    const path = url.pathname
    if (path === '/api/account-email/account-a/connection') {
      return json({
        success: true,
        data: { status: 'connected', connectionId: 'conn-a', canReply: false, checkedAt: at },
      })
    }
    if (path === '/api/chats') {
      return json({
        success: true,
        data: [
          {
            id: 'chat-1',
            lineAccountId: 'account-a',
            friendId: 'friend-a',
            friendName: '山田太郎',
            operatorId: 'op-other',
            status: 'unread',
            isUnread: false,
            lastMessageAt: at,
            lastMessageContent: 'お元気ですか',
            lastMessageType: 'text',
            lastMessageDirection: 'incoming',
          },
          {
            id: 'email:th-1',
            channel: 'email',
            emailSource: 'account',
            lineAccountId: 'account-a',
            connectionId: 'conn-a',
            threadId: 'th-1',
            friendId: '',
            friendName: 'メール顧客',
            operatorId: 'op-other',
            status: 'unread',
            isUnread: false,
            canReply: false,
            revision: 1,
            lastMessageAt: at,
            lastMessageContent: '確認お願いします',
            lastMessageType: 'text',
            lastMessageDirection: 'incoming',
          },
        ],
      })
    }
    if (path === '/api/chats/stats') {
      return json({ success: true, data: { total: 1, unread: 1, inProgress: 0, onHold: 0, resolved: 0, oldestUnansweredMinutes: null, assigneeUnread: [] } })
    }
    if (path === '/api/support/inbox') {
      return json({
        success: true,
        data: {
          items: [
            {
              id: 'email:th-1',
              threadId: 'th-1',
              customerName: 'メール顧客',
              customerIdentifier: 'mail@example.test',
              subject: '件名テスト',
              preview: '確認お願いします',
              status: 'unread',
              assignedStaffId: 'op-other',
              isUnread: false,
              lastIncomingAt: at,
              lastMessageAt: at,
            },
          ],
          summary: { total: 1 },
        },
      })
    }
    if (path === '/api/operators') {
      return json({ success: true, data: [{ id: 'op-other', name: '佐々木' }] })
    }
    if (path === '/api/inbox/saved-views') return json({ success: true, data: [] })
    if (path === '/api/templates') {
      return json({
        success: true,
        data: {
          items: [
            {
              id: 'tp-1',
              accountId: 'account-a',
              name: '発送のご案内',
              category: 'general',
              messageType: 'text',
              messageContent: '本日発送しました。',
              folderId: null,
              createdAt: at,
              updatedAt: at,
            },
          ],
          total: 1,
          limit: 100,
        },
      })
    }
    if (path === '/api/folders') return json({ success: true, data: [] })
    if (path === '/api/chats/chat-1') {
      if (fixture.detailFail) return json({ success: false, error: 'internal error' }, 500)
      return json({
        success: true,
        data: {
          id: 'chat-1',
          friendId: 'friend-a',
          friendName: '山田太郎',
          friendRealName: '山田 本名',
          friendPictureUrl: null,
          isAttention: true,
          operatorId: 'op-other',
          status: 'unread',
          notes: null,
          revision: 1,
          lastMessageAt: at,
          createdAt: at,
          total: 0,
          messages: [],
          hasMoreMessages: false,
        },
      })
    }
    if (path === '/api/support/email/threads/th-1') {
      return json({
        success: true,
        data: {
          thread: {
            id: 'th-1',
            subject: '件名テスト',
            customer_name: 'メール顧客',
            customer_email: 'mail@example.test',
            status: 'unread',
            assigned_staff_id: null,
            notes: null,
            revision: 1,
          },
          messages: [],
        },
      })
    }
    return json({ success: true, data: {} })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('受信箱の画面動作と絞り込みクエリ', () => {
  it('テンプレートは選択だけでは送信しない', async () => {
    const sendSpy = vi.spyOn(api.chats, 'send')
    const onPick = vi.fn()
    render(
      React.createElement(TemplatePicker, {
        open: true,
        onClose: vi.fn(),
        onPick,
      }),
    )
    const templateItem = await screen.findByText('発送のご案内')
    fireEvent.click(templateItem)
    const insertButton = screen.queryByRole('button', { name: /挿入|入力欄へ|選ぶ/ })
    if (insertButton) fireEvent.click(insertButton)
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('メールの内部メモダイアログに重複する閉じるボタンを置かない', async () => {
    render(React.createElement(EmailThread, { threadId: 'th-1', onBack: vi.fn() }))
    expect(await screen.findByText('メール顧客')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '内部メモ' }))
    const dialog = await screen.findByRole('dialog', { name: '内部メモ' })
    const footer = dialog.querySelector('[data-dialog-actions="true"]') as HTMLElement
    expect(within(footer).queryByRole('button', { name: '閉じる' })).toBeNull()
    expect(within(footer).getByRole('button', { name: 'キャンセル' })).toBeTruthy()
  })

  it('メールの絞り込み条件をクエリへそのまま組み立てる', () => {
    for (const assignee of ['staff-1', 'unassigned']) {
      for (const quickFilter of ['reply', 'overdue'] as const) {
        const query = new URLSearchParams(buildSupportEmailInboxQuery({ status: 'all', assignee, unreadOnly: true, quickFilter }))
        expect(query.get('assignee')).toBe(assignee)
        expect(query.get('unreadOnly')).toBe('1')
        expect(query.get('quickFilter')).toBe(quickFilter)
      }
    }
  })

  it('一括確認や自分担当チップを出さず、サーバー応答の行を再絞り込みしない。詳細失敗でも内部文を出さない', async () => {
    fixture.detailFail = true
    const { container } = render(React.createElement(ChatsPage))
    expect(await screen.findByText('山田太郎')).toBeTruthy()
    expect(screen.getByText('メール顧客')).toBeTruthy()

    expect(screen.queryByText('すべて確認済みにする')).toBeNull()
    expect(screen.queryByRole('button', { name: '自分担当' })).toBeNull()

    fireEvent.click(screen.getByText('山田太郎'))
    await waitFor(() => {
      expect(container.textContent).not.toContain('チャット詳細の読み込みに失敗しました:')
    })
  })
})
