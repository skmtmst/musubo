// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ get: vi.fn(), versions: vi.fn(), create: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: m.push }), useSearchParams: () => new URLSearchParams('id=source'), usePathname: () => '/templates/detail' }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [{ id: 'account', name: '見本の店' }], selectedAccountId: 'account', loading: false }) }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, templates: { ...actual.api.templates, get: m.get, versions: m.versions, create: m.create, list: vi.fn(async () => ({ success: true, data: [] })) }, folders: { list: vi.fn(async () => ({ success: true, data: [] })) } } } })
import TemplateDetail from './detail'
const source = { id: 'source', name: '見本の本文', messageType: 'text', messageContent: '1通目', accountId: 'account', folderId: null, category: 'general', publishedVersion: 1, draftRevision: 0, usedBy: null, hasDraft: false }
const bubbles = [{ id: 'one', type: 'text', content: { text: '1通目' } }, { id: 'two', type: 'text', content: { text: '2通目' } }]
const question = { text: '希望は？', tapMode: 'single', choices: [{ label: '見本の商品', behavior: 'none' }] }
beforeEach(() => { m.get.mockResolvedValue({ success: true, data: source }); m.versions.mockResolvedValue({ success: true, data: [{ versionNumber: 1, status: 'in_use', messageType: 'text', messageContent: '1通目', createdAt: '2026-12-01' }] }); m.create.mockResolvedValue({ success: true, data: { id: 'copy' } }) })
afterEach(() => { cleanup(); vi.resetAllMocks() })
it.each([
  ['carousel', null, '/templates/carousel?id=source'],
  ['text', null, '/templates/edit?id=source'],
  ['text', question, '/templates/questions/new?id=source'],
])('種類 %s の編集先を保つ', async (messageType, question, href) => {
  const carousel = JSON.stringify({ type: 'carousel', contents: [{ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '見本' }] } }] })
  m.get.mockResolvedValue({ success: true, data: { ...source, messageType, question, messageContent: messageType === 'carousel' ? carousel : '本文' } })
  render(<TemplateDetail />)
  expect((await screen.findByRole('link', { name: '編集する' })).getAttribute('href')).toBe(href)
})
it('公開した複数通をすべて複製し、下書きの本文を混ぜない', async () => {
  m.get.mockResolvedValue({ success: true, data: { ...source, hasDraft: true, messageContent: '未公開の本文' } })
  m.versions.mockResolvedValue({ success: true, data: [{ versionNumber: 1, status: 'in_use', messageType: 'text', messageContent: '1通目', messageBubbles: bubbles, createdAt: '2026-12-01' }] })
  render(<TemplateDetail />); fireEvent.click(await screen.findByRole('button', { name: '複製する' }))
  await waitFor(() => expect(m.create).toHaveBeenCalled())
  expect(m.create.mock.calls[0][0]).toMatchObject({ messageContent: '1通目', messageBubbles: bubbles })
})
it('公開した質問と選択肢を未公開のコピーへ渡す', async () => {
  m.versions.mockResolvedValue({ success: true, data: [{ versionNumber: 1, status: 'in_use', messageType: 'text', messageContent: '希望は？', question, createdAt: '2026-12-01' }] })
  render(<TemplateDetail />); fireEvent.click(await screen.findByRole('button', { name: '複製する' }))
  await waitFor(() => expect(m.create).toHaveBeenCalled())
  expect(m.create.mock.calls[0][0]).toMatchObject({ question, questionStatus: 'draft' })
})
