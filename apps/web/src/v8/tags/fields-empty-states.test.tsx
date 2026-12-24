// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import FieldsTable from './fields-table'
import type { useFieldsTab } from './use-fields-tab'
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
afterEach(cleanup)
function model(filtered = false) {
 return { canEdit: true, items: [], visible: [], liveOrder: { shown: [] }, loaded: true, status: 'ready', filterActive: filtered,
  setQuery: vi.fn(), setType: vi.fn(), setFolderFilter: vi.fn(), createButton: () => <button>情報欄を作る</button>,
 } as unknown as ReturnType<typeof useFieldsTab>
}
it('情報欄がないときに情報欄の名前と作成操作を示す', () => {
 render(<FieldsTable {...model()} />)
 expect(screen.getByText('まだ情報欄がありません')).toBeTruthy()
 expect(screen.getByRole('button', { name: '情報欄を作る' })).toBeTruthy()
})
it('情報欄が0件でも検索中は条件を外し作成操作を重ねない', () => {
 const state = model(true)
 render(<FieldsTable {...state} />)
 expect(screen.getByText('条件に合うものがありません')).toBeTruthy()
 expect(screen.queryByRole('button', { name: '情報欄を作る' })).toBeNull()
 fireEvent.click(screen.getByRole('button', { name: '条件を外す' }))
 expect(state.setQuery).toHaveBeenCalledWith('')
 expect(state.setType).toHaveBeenCalledWith('all')
 expect(state.setFolderFilter).toHaveBeenCalledWith('')
})
