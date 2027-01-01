// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OptionMatch } from './combobox'
import { EntityPickerField } from './entity-picker'
import MultiSelect from './multi-select'
import { searchText } from './search-text'

afterEach(cleanup)

it('ひらがな・カタカナ・全角半角・大文字小文字をそろえる', () => {
  expect(searchText('エビ')).toBe(searchText('えび'))
  expect(searchText('ｴﾋﾞ')).toBe('えび')
  expect(searchText('ＶＩＰ')).toBe('vip')
  expect(searchText('コース')).toBe('こーす')
})

it('「えび」で「エビ」の候補が残り、太字は元の字に付く', () => {
  render(<MultiSelect aria-label="食材" options={[{ value: 'ebi', label: 'エビ' }, { value: 'kani', label: 'カニ' }]} values={[]} onChange={vi.fn()} />)
  const input = screen.getByRole('combobox', { name: '食材' })
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: 'えび' } })
  expect(screen.getByRole('option', { name: /エビ/ })).toBeTruthy()
  expect(screen.queryByRole('option', { name: /カニ/ })).toBeNull()
  cleanup()
  const { container } = render(<OptionMatch label="甘エビ" query="えび" />)
  expect(container.querySelector('strong')?.textContent).toBe('エビ')
})

it('選ぶ窓も「えび」で「エビ」を探せる', async () => {
  render(<EntityPickerField label="タグ" noun="タグ" items={[{ id: 'a', name: 'エビ好き', folderId: null }, { id: 'b', name: 'カニ好き', folderId: null }]} value="" onChange={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /^タグ：/ }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'えび' } })
  await waitFor(() => expect(screen.queryByText('カニ好き')).toBeNull())
  expect(screen.getByText('エビ好き')).toBeTruthy()
})
