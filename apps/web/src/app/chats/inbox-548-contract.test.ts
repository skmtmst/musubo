// @vitest-environment happy-dom
import ts from 'typescript'
import { resolve } from 'node:path'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { ChatDetail, ChatDetailMessage } from '@/lib/api'

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => nav.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/chats',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店', emailInboxEnabled: true }, loading: false }),
}))

import ChatsPage from './page'

afterEach(() => {
  nav.params = new URLSearchParams()
  cleanup()
  vi.unstubAllGlobals()
})

describe('会話詳細の型契約とメール取得失敗の表示', () => {
  it('ChatDetailMessage は向き・種別・職員名・シナリオ名を持ち、senderType を含まない', () => {
    expectTypeOf<ChatDetailMessage['direction']>().toEqualTypeOf<'incoming' | 'outgoing'>()
    expectTypeOf<ChatDetailMessage['messageType']>().toEqualTypeOf<string>()
    expectTypeOf<ChatDetailMessage['sentByStaffName']>().toEqualTypeOf<string | null>()
    expectTypeOf<ChatDetailMessage['scenarioName']>().toEqualTypeOf<string | null>()
    expectTypeOf<ChatDetail['messages']>().toEqualTypeOf<ChatDetailMessage[]>()

    // apps/web/tsconfig.json は *.test.ts を除外するため、型レベル契約を TS コンパイラで直接検証する。
    const apiEntry = resolve(__dirname, '../../lib/api.ts')
    const virtualFile = resolve(__dirname, '__chat_detail_type_check__.ts')
    const source = `
      import type { ChatDetail, ChatDetailMessage } from './../../lib/api';
      type AssertEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : never;
      export const okDirection: AssertEqual<ChatDetailMessage['direction'], 'incoming' | 'outgoing'> = true;
      export const okType: AssertEqual<ChatDetailMessage['messageType'], string> = true;
      export const okStaff: AssertEqual<ChatDetailMessage['sentByStaffName'], string | null> = true;
      export const okScenario: AssertEqual<ChatDetailMessage['scenarioName'], string | null> = true;
      export const okMessages: AssertEqual<ChatDetail['messages'], ChatDetailMessage[]> = true;
      export const noSenderType: AssertEqual<'senderType' extends keyof ChatDetailMessage ? true : false, false> = true;
    `
    const options: ts.CompilerOptions = {
      noEmit: true,
      strict: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      baseUrl: resolve(__dirname, '../..'),
      paths: { '@/*': ['*'] },
    }
    const host = ts.createCompilerHost(options)
    const origGetSourceFile = host.getSourceFile.bind(host)
    host.getSourceFile = (fileName, langVersion) =>
      fileName === virtualFile ? ts.createSourceFile(fileName, source, langVersion) : origGetSourceFile(fileName, langVersion)
    const program = ts.createProgram([virtualFile, apiEntry], options, host)
    const diags = program.getSemanticDiagnostics(program.getSourceFile(virtualFile))
    expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
  })

  it('メール接続確認の取得に失敗するとエラー案内を出し、再試行成功でエラーを消す', async () => {
    let emailFails = true
    vi.stubGlobal('fetch', async (input: unknown) => {
      const raw = typeof input === 'string' ? input : String(input)
      const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
      if (url.pathname === '/api/account-email/account-a/connection') {
        if (emailFails) return json({ success: false, error: 'mail failed' }, 500)
        return json({ success: true, data: { status: 'connected', connectionId: 'conn-a', canReply: false, checkedAt: '2026-10-01T00:00:00Z' } })
      }
      if (url.pathname === '/api/chats') return json({ success: true, data: [] })
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-1', role: 'owner', name: '担当者' } })
      return json({ success: true, data: [] })
    })

    const { container } = render(React.createElement(ChatsPage))
    await waitFor(() => {
      expect(container.textContent).toMatch(/メール.*読み込めませんでした|受信箱を読み込めませんでした/)
    })

    emailFails = false
    const retry = screen.getByRole('button', { name: /もう一度|再試行/ })
    fireEvent.click(retry)
    await waitFor(() => {
      expect(container.textContent).not.toMatch(/メール.*読み込めませんでした|受信箱を読み込めませんでした/)
    })
  })

  it('接続確認後にメール一覧が失敗または不正応答のときもエラー案内を出し、再試行成功で会話を表示する', async () => {
    nav.params = new URLSearchParams('channel=email')
    let mode: 'http503' | 'malformed' | 'ok' = 'http503'
    vi.stubGlobal('fetch', async (input: unknown) => {
      const raw = typeof input === 'string' ? input : String(input)
      const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
      if (url.pathname === '/api/account-email/account-a/connection') {
        return json({ success: true, data: { status: 'connected', connectionId: 'conn-a', canReply: false, checkedAt: '2026-10-01T00:00:00Z' } })
      }
      if (url.pathname === '/api/chats' && url.searchParams.get('channel') === 'email') {
        if (mode === 'http503') return json({ success: false, error: 'list down' }, 503)
        if (mode === 'malformed') return json({ success: true, data: null }, 200)
        return json({
          success: true,
          data: [{
            id: 'email:thread-1', channel: 'email', emailSource: 'account', lineAccountId: 'account-a',
            connectionId: 'conn-a', threadId: 'thread-1', friendId: '', friendName: '問い合わせ太郎',
            status: 'unread', isUnread: true, canReply: false, revision: 1,
            lastMessageAt: '2026-10-01T00:00:00Z', lastMessageContent: '在庫確認', lastMessageType: 'text', lastMessageDirection: 'incoming',
          }],
        })
      }
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-1', role: 'owner', name: '担当者' } })
      return json({ success: true, data: [] })
    })

    const { container } = render(React.createElement(ChatsPage))
    await waitFor(() => {
      expect(container.textContent).toContain('メールを読み込めませんでした。')
    })

    mode = 'malformed'
    fireEvent.click(screen.getByRole('button', { name: /もう一度|再試行/ }))
    await waitFor(() => {
      expect(container.textContent).toContain('メールを読み込めませんでした。')
    })
    expect(container.querySelector('[data-inbox-list-state="empty"]')).toBeNull()

    mode = 'ok'
    fireEvent.click(screen.getByRole('button', { name: /もう一度|再試行/ }))
    await waitFor(() => {
      expect(container.textContent).toContain('問い合わせ太郎')
    })
    expect(container.textContent).not.toContain('メールを読み込めませんでした。')
  })
})
