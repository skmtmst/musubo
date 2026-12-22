// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { PageChromeProvider, usePageChrome } from '@/components/shell/page-chrome'
import Breadcrumb from '@/components/layout/breadcrumb'
import SettingsPage from './page'

vi.mock('@/v8/settings/features/screen', () => ({ default: () => <main>機能設定</main> }))
vi.mock('@/components/shared/list-navigation', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
function Chrome() {
  const { title, crumbs } = usePageChrome()
  return <Breadcrumb items={[{ label: 'ホーム', href: '/' }, ...(crumbs ?? []), { label: title ?? '' }]} />
}
afterEach(cleanup)
it('機能設定から設定の入口へパンくずで戻れる', () => {
  render(<PageChromeProvider><SettingsPage /><Chrome /></PageChromeProvider>)
  const nav = screen.getByRole('navigation', { name: 'パンくず' })
  expect(within(nav).getByRole('link', { name: 'ホーム' }).getAttribute('href')).toBe('/')
  expect(within(nav).getByRole('link', { name: '設定' }).getAttribute('href')).toBe('/settings/customer-look')
  expect(nav.textContent).toBe('ホーム›設定›機能設定')
})
