// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MENU_SECTIONS } from '@/lib/menu'
import PageHeaderH2 from '@/components/layout/page-header-h2'
import TopBar from '@/components/shared/top-bar'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/nen-campaigns',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

afterEach(cleanup)

function menuLabel(href: string): string | undefined {
  for (const section of MENU_SECTIONS) {
    const item = section.items.find((candidate) => candidate.href === href)
    if (item) return item.label
  }
  return undefined
}

describe('h1は1画面に1つに保つ', () => {
  it('PageHeaderH2 は h2 を描き、h1 を描かない', () => {
    const html = renderToStaticMarkup(
      <PageHeaderH2
        breadcrumb={[{ label: '専用機能' }, { label: 'NEN配信' }]}
        title="NEN配信"
        description=""
      />,
    )
    expect(html).toContain('<h2')
    expect(html).not.toContain('<h1')
  })

  it('TopBar はパンくずやヘッダ帯に h1 を置かない', () => {
    const { container } = render(
      <TopBar
        title="NEN配信"
        userName="担当者"
        accounts={[{ id: 'acc-1', name: '本店' }]}
        selectedAccountId="acc-1"
        onAccountChange={vi.fn()}
        v8Chrome
      />,
    )
    expect(container.querySelector('h1')).toBeNull()
  })
})

describe('画面名とナビ名の一致', () => {
  it('ナビ項目名が監査対象ルートに対して正しい', () => {
    expect(menuLabel('/affiliates?tab=affiliates')).toBe('成果とアフィリエイト')
    expect(menuLabel('/affiliates?tab=points')).toBe('コンバージョン')
    expect(menuLabel('/nen-members')).toBe('投稿')
    expect(menuLabel('/nen-campaigns')).toBe('NEN配信')
    expect(menuLabel('/ec-commerce')).toBe('EC連携')
  })
})
