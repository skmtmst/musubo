// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'

type FetchCall = { url: string; method: string; body?: string }

const net = vi.hoisted(() => ({
  calls: [] as FetchCall[],
  fetchApi: vi.fn(),
}))

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: (url: string, init?: RequestInit) => {
      net.calls.push({ url, method: (init?.method ?? 'GET').toUpperCase(), body: typeof init?.body === 'string' ? init.body : undefined })
      return net.fetchApi(url, init)
    },
  }
})
vi.mock('@/components/chats/template-picker', () => ({ default: () => null }))
vi.mock('@/components/shared/select', () => ({
  default: ({ 'aria-label': label, value, onChange, options }: {
    'aria-label'?: string
    value: string
    onChange: (value: string) => void
    options: Array<{ value: string; label: string }>
  }) =>
    React.createElement(
      'select',
      { 'aria-label': label, value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) },
      options.map((option) => React.createElement('option', { key: option.value, value: option.value }, option.label)),
    ),
}))

import EmailThread from './email-thread'

beforeEach(() => {
  net.calls.length = 0
  net.fetchApi.mockReset().mockImplementation((url: string) => {
    if (url.startsWith('/api/operators')) {
      return Promise.resolve({ success: true, data: [{ id: 'op-1', name: '担当A' }] })
    }
    if (url === '/api/support/email/threads/th-1') {
      return Promise.resolve({
        success: true,
        data: {
          thread: {
            id: 'th-1',
            subject: '発送について',
            customer_name: '田中様',
            customer_email: 'tanaka@example.test',
            status: 'unread',
            assigned_staff_id: null,
            notes: '',
            revision: 1,
          },
          messages: [],
        },
      })
    }
    return Promise.resolve({ success: true })
  })
})

afterEach(cleanup)

describe('メールスレッドの経路と操作部品', () => {
  it('対応状況・担当・内部メモ・返信をそれぞれ定められた経路とHTTPメソッドで送る', async () => {
    render(React.createElement(EmailThread, { threadId: 'th-1', onBack: vi.fn() }))

    expect(await screen.findByText('田中様')).toBeTruthy()
    expect(screen.getByRole('button', { name: /テンプレートを選択/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /送信の設定/ })).toBeTruthy()

    // 対応状況の更新は PATCH /status
    const statusSelect = screen.getByLabelText(/対応/)
    fireEvent.change(statusSelect, { target: { value: 'in_progress' } })
    await waitFor(() => {
      expect(net.calls.some((c) => c.url === '/api/support/email/threads/th-1/status' && c.method === 'PATCH')).toBe(true)
    })

    // 担当の更新は PATCH /assignee
    const assigneeControl = screen.getByRole('button', { name: '担当者を変更する' })
    if (assigneeControl.tagName === 'SELECT') {
      fireEvent.change(assigneeControl, { target: { value: 'staff:op-1' } })
    } else {
      await pickEntity(assigneeControl.getAttribute('aria-label') ?? '担当', '担当A')
    }
    await waitFor(() => {
      expect(net.calls.some((c) => c.url === '/api/support/email/threads/th-1/assignee' && c.method === 'PATCH')).toBe(true)
    })

    // 内部メモはダイアログで編集し PATCH /notes で保存
    fireEvent.click(screen.getByRole('button', { name: '内部メモ' }))
    const memoDialog = await screen.findByRole('dialog', { name: '内部メモ' })
    expect(memoDialog.textContent).toContain('担当者だけに表示され、相手には送信されません。')
    fireEvent.change(within(memoDialog).getByLabelText('メモ内容'), { target: { value: '引き継ぎメモ' } })
    fireEvent.click(within(memoDialog).getByRole('button', { name: '保存する' }))
    await waitFor(() => {
      expect(net.calls.some((c) => c.url === '/api/support/email/threads/th-1/notes' && c.method === 'PATCH')).toBe(true)
    })

    // 返信は POST /reply
    const replyInput = screen.getByLabelText('メールの返信を入力')
    fireEvent.change(replyInput, { target: { value: '本日発送いたしました。' } })
    fireEvent.click(screen.getByRole('button', { name: 'メールで返信' }))
    await waitFor(() => {
      expect(net.calls.some((c) => c.url === '/api/support/email/threads/th-1/reply' && c.method === 'POST')).toBe(true)
    })
  })
})
