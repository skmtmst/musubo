// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const access = vi.hoisted(() => ({ templates: true, broadcasts: true }))
const m = vi.hoisted(() => ({ get: vi.fn(), versions: vi.fn(), create: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: m.push }), useSearchParams: () => new URLSearchParams('id=source'), usePathname: () => '/templates/detail' }))
vi.mock('next/link', () => ({ default: ({ children, href, ...props }: React.ComponentProps<'a'>) => <a href={href} {...props}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [{ id: 'account', name: '見本の店' }], selectedAccountId: 'account', loading: false }) }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: (feature: 'templates' | 'broadcasts') => access[feature] }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, templates: { ...actual.api.templates, get: m.get, versions: m.versions, create: m.create, list: vi.fn(async () => ({ success: true, data: [] })) }, folders: { list: vi.fn(async () => ({ success: true, data: [] })) } } } })
import TemplateDetail from './detail'
const source = { id: 'source', name: '見本の本文', messageType: 'text', messageContent: '1通目', accountId: 'account', folderId: null, category: 'general', publishedVersion: 1, draftRevision: 0, usedBy: null, hasDraft: false }
const bubbles = [{ id: 'one', type: 'text', content: { text: '1通目' } }, { id: 'two', type: 'text', content: { text: '2通目' } }]
const question = { text: '希望は？', tapMode: 'single', choices: [{ label: '見本の商品', behavior: 'none' }] }
beforeEach(() => { access.templates = true; access.broadcasts = true; m.get.mockResolvedValue({ success: true, data: source }); m.versions.mockResolvedValue({ success: true, data: [{ versionNumber: 1, status: 'in_use', messageType: 'text', messageContent: '1通目', createdAt: '2026-12-01' }] }); m.create.mockResolvedValue({ success: true, data: { id: 'copy' } }) })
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

it('本文の編集と一斉配信への利用を同じ操作のまとまりから選べる', async () => {
  render(<TemplateDetail />)
  const edit = await screen.findByRole('link', { name: '編集する' })
  const actions = edit.closest('[data-detail-actions]')
  expect(actions).not.toBeNull()
  expect(actions?.querySelector('a[href="/broadcasts/new?templatePicker=1&templateId=source"]')).toBeTruthy()
})

it('未公開の変更がある本文では、公開済みの版を使う副操作として示す', async () => {
  m.get.mockResolvedValue({ success: true, data: { ...source, hasDraft: true } })
  render(<TemplateDetail />)
  expect((await screen.findByRole('link', { name: '公開済みの版を一斉配信で使う' })).getAttribute('data-variant')).toBe('secondary')
})
it('一斉配信の権限がない場合は利用操作を無効にし編集は使える', async () => {
  access.broadcasts = false
  render(<TemplateDetail />)
  const button = await screen.findByRole('button', { name: '一斉配信で使う' }) as HTMLButtonElement
  expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(true)
  expect(screen.getByRole('link', { name: '編集する' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: '一斉配信で使う' })).toBeNull()
})

it('公開した版がないテンプレートは利用操作を無効にする', async () => {
 m.get.mockResolvedValue({ success: true, data: { ...source, hasDraft: true, publishedVersion: 0 } })
 m.versions.mockResolvedValue({ success: true, data: [] })
 render(<TemplateDetail />)
 const button = await screen.findByRole('button', { name: '一斉配信で使う' }) as HTMLButtonElement
 expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(true)
 expect(screen.queryByRole('link', { name: '一斉配信で使う' })).toBeNull()
})

it('版の履歴では別年の日付と時刻を一覧の共通書式で表示する', async () => {
 m.versions.mockResolvedValue({ success: true, data: [{ versionNumber: 1, status: 'in_use', messageType: 'text', messageContent: '本文', createdAt: '2025-08-21T09:02:00Z' }] })
 render(<TemplateDetail />)
 const date = await screen.findByText('2025/08/21')
 expect(date.closest('[data-list-date-time]')?.textContent).toBe('2025/08/21 18:02')
})
