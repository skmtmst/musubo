// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { newBlockId, type FormBlock } from '@line-crm/shared'
import BlockEditor from './block-editor'
import { EMPTY_REFS } from './form-refs'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(cleanup)

const block = { id: newBlockId(), kind: 'input', type: 'booking', name: 'q1', label: '予約', booking: { menuId: 'menu-1', staffId: 'staff-1', daysAhead: 14 } } as FormBlock

function mount(props: Partial<React.ComponentProps<typeof BlockEditor>>) {
  return render(<BlockEditor block={block} index={0} sections={[]} refs={EMPTY_REFS} selected onSelect={() => {}} onChange={() => {}} {...props} />)
}

it('詳しい設定の予約メニュー・担当は、読み込み中に「今は選べません」と決めつけない', () => {
  mount({ bookingMenusStatus: 'loading' })
  expect(screen.getAllByText('読み込み中…').length).toBe(2)
  expect(screen.queryByText(/現在は選べません|今は選べません/)).toBeNull()
})

it('予約メニュー・担当を読めなかった時は、読み込めなかったと出す', () => {
  mount({ bookingMenusStatus: 'error', bookingStaffErrors: { 'menu-1': true } })
  expect(screen.getByText('予約メニューを読み込めませんでした')).toBeTruthy()
  expect(screen.getByText('担当を読み込めませんでした')).toBeTruthy()
  expect(screen.queryByText(/現在は選べません|今は選べません/)).toBeNull()
})

it('読み終えて保存した予約メニューが無い時だけ、選び直しを求める', () => {
  mount({ bookingMenusStatus: 'ready', refs: { ...EMPTY_REFS, bookingMenus: [{ id: 'menu-2', name: '別のメニュー', durationMinutes: 30 }], bookingMenuStaff: { 'menu-1': [] } } })
  expect(screen.getByText('予約メニューは今は選べません')).toBeTruthy()
  expect(screen.getByText('担当は今は選べません')).toBeTruthy()
})

const confirmOf = (dialog: HTMLElement) => within(dialog).getAllByRole('button').filter((button) => /^(選択する|選ぶ)$/.test(button.textContent ?? '')).at(-1) as HTMLButtonElement

it('担当を読めない時も、窓に失敗を出したまま「だれでも」を選べる', async () => {
  mount({ bookingMenusStatus: 'ready', refs: { ...EMPTY_REFS, bookingMenus: [{ id: 'menu-1', name: 'カット', durationMinutes: 30 }] } as never, bookingStaffErrors: { 'menu-1': true } })
  fireEvent.click(screen.getByRole('button', { name: '担当' }))
  const picker = (await screen.findAllByRole('dialog')).at(-1)!
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  fireEvent.click(within(picker).getByRole('radio', { name: 'だれでも' }))
  expect(confirmOf(picker).disabled).toBe(false)
})
