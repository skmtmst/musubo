// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MemberTab } from './parts'
vi.mock('next/link', () => ({ default: ({ children, href, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => <a href={href} {...rest}>{children}</a> }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/nen/members', useSearchParams: () => new URLSearchParams() }))
const style = vi.hoisted(() => ({ style: 'ec', styleSelected: true }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ status: 'ready', data: style }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('./list', () => ({ default: () => <p>会員の一覧</p> }))
vi.mock('./ranks', () => ({ default: () => <p>ランクの設定</p> }))
vi.mock('./lifetime', () => ({ default: () => <p>節目の設定</p> }))
import MembersV8 from './members'
const props = (tab: MemberTab) => ({ accountId: 'account-a', tab, status: 'ready' as const, settings: null, onRetry: vi.fn(), onSaved: vi.fn(), onChangeTab: vi.fn() })
afterEach(cleanup)
it.each(['members', 'ranks', 'lifetime'] as const)('会員機能を利用できるアカウントなら%sでEC照合を表示する', tab => {
  render(<MembersV8 {...props(tab)} />)
  expect(within(screen.getByRole('tablist', { name: '会員の切り替え' })).getByRole('tab', { name: 'ECとの照合' }).getAttribute('href')).toBe('/ec-commerce/identity-candidates')
})
it('会員機能が利用できない場合はEC照合を表示しない', () => {
  render(<MembersV8 {...props('members')} status="forbidden" />)
  expect(screen.queryByText('ECとの照合')).toBeNull()
})

it.each([{ style: 'standard', styleSelected: true }, { style: 'ec', styleSelected: false }])('ECの遷移先を開けないスタイルなら入口を出さない %#', value => {
  Object.assign(style, value)
  render(<MembersV8 {...props('members')} />)
  expect(screen.queryByText('ECとの照合')).toBeNull()
  Object.assign(style, { style: 'ec', styleSelected: true })
})
