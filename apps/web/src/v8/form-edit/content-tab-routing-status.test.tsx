// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emptyLayout } from '@line-crm/shared'

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [] }), useMaybeAccount: () => ({ selectedAccountId: 'acc-1', accounts: [] }) }))

import { ContentTab } from './content-tab'

afterEach(cleanup)

const noop = () => {}
function show(bookingMenusStatus: 'loading' | 'error') {
  const block = { id: 'book', kind: 'input', type: 'booking', name: 'booking', label: '予約' }
  const layout = emptyLayout()
  layout.sections[0].blocks = [block as never]
  render(<ContentTab layout={layout} page={0} blocks={[block as never]} refs={{ bookingMenus: [] } as never} selectedBlockId={null} inputCount={1} accountId="acc-1"
    onSelectPage={noop} onAddPage={noop} onRenamePage={() => true} onDuplicatePage={noop} onRemovePage={noop} onSelectBlock={noop} onAddBlock={noop} onPatchBlock={noop} onMoveBlock={noop} onDuplicateBlock={noop} onRemoveBlock={noop}
    bookingMenusStatus={bookingMenusStatus} routing={{ enabled: true, rules: [], fallback: { menuId: 'm-1' } }} routingStores="single" onChangeRouting={noop} />)
}
const menuField = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('button')?.getAttribute('aria-label')?.includes('の出すメニュー') || el.querySelector('[aria-label$="の出すメニュー"]'))

it('画面が予約メニューを読み込み中なら、行き先のメニュー欄も赤くせず読み込み中と出す', () => {
  show('loading')
  expect(menuField()?.textContent).toContain('読み込み中')
  expect(menuField()?.querySelector('[aria-invalid="true"]')).toBeNull()
})

it('画面が予約メニューを読み込めなかったなら、行き先のメニュー欄も読み込めなかったと出す', () => {
  show('error')
  expect(menuField()?.textContent).toContain('予約メニューを読み込めませんでした')
})
