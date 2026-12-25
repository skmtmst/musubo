// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('@/components/auto-replies/inline-action-list', () => ({ useActionOptions: () => ({ tags: [], fields: [], marks: [], scenarios: [], vars: [], notificationRules: [] }) }))
vi.mock('@/lib/api', () => ({ api: { folders: { list: async () => ({ success: true, data: [] }) } } }))

import { TemplateRichEditor } from '@/v8/template-edit/public/rich/index'
import { hqTemplateTabsForStarterSets } from '../hq-templates/store-list-options'
import { Tabs } from '@/components/shared/tabs'
import { isRichMessageOpen } from './screens'

afterEach(cleanup)

/** 画面側の作りが変わって見分けられなくなった時に、むすぼんが出てしまう前に気づけるようにする。 */
describe('本物の部品で、リッチメッセージの画面を見分ける', () => {
  it.each(['page', 'dialog'] as const)('作る窓・ページ（%s）', (presentation) => {
    expect(isRichMessageOpen()).toBe(false)
    render(<TemplateRichEditor presentation={presentation} />)
    expect(isRichMessageOpen()).toBe(true)
  })

  it('統括の一覧のタブは、リッチメッセージを選んでいる時だけ', () => {
    const open = (kind: string) => hqTemplateTabsForStarterSets().map((tab) => ({ ...tab, count: 2, current: tab.href === `/hq/templates?kind=${kind}` }))
    const list = render(<Tabs label="種類" items={open('rich_message')} />)
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(1)
    expect(isRichMessageOpen()).toBe(true)
    list.rerender(<Tabs label="種類" items={open('message')} />)
    expect(isRichMessageOpen()).toBe(false)
  })
})
