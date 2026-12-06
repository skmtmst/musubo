// @vitest-environment happy-dom
import { useState } from 'react'
import type { RestaurantReservationAllergy } from '@line-crm/shared'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const net = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { accountSettings: { getAllergyOptions: net.read, saveAllergyOptions: net.save } } }))
import ReservationAllergySelect from './reservation-allergy-select'
import { SaveErrorScope, useSaveFormErrors } from './save-form-errors'
function Sample({ role }: { role: string }) {
  const [values, setValues] = useState<RestaurantReservationAllergy[]>([])
  return <><ReservationAllergySelect accountId="account" role={role} values={values} onChange={setValues} /><output>{JSON.stringify(values)}</output></>
}
beforeEach(() => { net.read.mockResolvedValue({ success: true, data: { version: 3, options: ['卵', '乳', '小麦'] } }); net.save.mockResolvedValue({ success: true, data: { version: 4 } }) })
afterEach(() => { cleanup(); vi.clearAllMocks() })
it('共通の候補を読み、複数の札を選択できる', async () => {
  render(<Sample role="staff" />)
  const box = await screen.findByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false))
  fireEvent.focus(box)
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: '卵' }))
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: '乳' }))
  expect(screen.getByText('[{"kind":"option","value":"卵"},{"kind":"option","value":"乳"}]')).toBeTruthy()
  expect(net.save).not.toHaveBeenCalled()
})
it('スタッフの候補外はこの予約のその他になり、共通候補は書き換えない', async () => {
  render(<Sample role="staff" />)
  const box = await screen.findByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false))
  fireEvent.focus(box); fireEvent.change(box, { target: { value: 'キウイ' } })
  fireEvent.click(screen.getByText('「その他：キウイ」として追加'))
  expect(screen.getByText('[{"kind":"other","value":"キウイ"}]')).toBeTruthy()
  expect(net.save).not.toHaveBeenCalled()
})
it('管理者は版を指定して共通候補を追加できる', async () => {
  render(<Sample role="admin" />)
  const box = await screen.findByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false))
  fireEvent.focus(box); fireEvent.change(box, { target: { value: 'キウイ' } })
  fireEvent.click(screen.getByText('「キウイ」を候補に追加'))
  await waitFor(() => expect(net.save).toHaveBeenCalledWith('account', ['卵', '乳', '小麦', 'キウイ'], 3))
  expect(await screen.findByText('[{"kind":"option","value":"キウイ"}]')).toBeTruthy()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function startAdding() {
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect(box).toHaveProperty('disabled', false))
  fireEvent.focus(box); fireEvent.change(box, { target: { value: 'キウイ' } })
  fireEvent.click(screen.getByRole('button', { name: '「キウイ」を候補に追加' }))
}
it('LINE未連携の管理者は標準8候補を選べるが共通候補は追加できない', () => {
  const role = 'owner'
  const change = vi.fn()
  render(<ReservationAllergySelect accountId={null} role={role} values={[]} onChange={change} />)
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  expect(box).toHaveProperty('disabled', false)
  fireEvent.focus(box)
  expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(8)
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: '卵', exact: true }))
  expect(change).toHaveBeenLastCalledWith([{ kind: 'option', value: '卵' }])
  change.mockClear()
  fireEvent.change(box, { target: { value: 'キウイ' } })
  const button = screen.getByRole('button', { name: /キウイ.*追加/ })
  expect(button).toHaveProperty('disabled', true)
  expect(screen.getByText(/LINE未連携の店舗では共通候補を追加できません/)).toBeTruthy()
  fireEvent.click(button); fireEvent.keyDown(box, { key: 'Enter' })
  expect(change).not.toHaveBeenCalled(); expect(net.save).not.toHaveBeenCalled(); expect(net.read).not.toHaveBeenCalled()
})
it('候補の保存を待つ間は再送せず、成功時は最新の選択と変更先を使う', async () => {
  const pending = deferred<{ success: boolean; data: { version: number } }>()
  net.save.mockReturnValueOnce(pending.promise)
  const oldChange = vi.fn(), nextChange = vi.fn()
  const view = render(<ReservationAllergySelect accountId="account" role="owner" values={[]} onChange={oldChange} />)
  await startAdding()
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  fireEvent.change(box, { target: { value: 'キウイ' } }); fireEvent.keyDown(box, { key: 'Enter' })
  expect(net.save).toHaveBeenCalledTimes(1)
  view.rerender(<ReservationAllergySelect accountId="account" role="owner" values={[{ kind: 'option', value: '乳' }]} onChange={nextChange} />)
  await act(async () => { pending.resolve({ success: true, data: { version: 4 } }) })
  expect(oldChange).not.toHaveBeenCalled()
  expect(nextChange).toHaveBeenCalledExactlyOnceWith([{ kind: 'option', value: '乳' }, { kind: 'option', value: 'キウイ' }])
})
it.each(['unmount', 'switch-back'] as const)('%s後に届く候補保存の成功を選択へ反映しない', async mode => {
  const pending = deferred<{ success: boolean; data: { version: number } }>()
  net.save.mockReturnValueOnce(pending.promise)
  const change = vi.fn()
  const props = { accountId: 'account', role: 'owner', values: [], onChange: change }
  const view = render(<ReservationAllergySelect {...props} />)
  await startAdding()
  if (mode === 'unmount') view.unmount()
  else {
    view.rerender(<ReservationAllergySelect {...props} accountId="other" />)
    view.rerender(<ReservationAllergySelect {...props} />)
  }
  await act(async () => { pending.resolve({ success: true, data: { version: 4 } }) })
  expect(change).not.toHaveBeenCalled()
})
it('古い保存の失敗は新しい店舗のエラーや保存ロックを変えない', async () => {
  const stale = deferred<never>(), fresh = deferred<{ success: boolean; data: { version: number } }>()
  net.save.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise)
  const change = vi.fn(), props = { role: 'owner', values: [], onChange: change }
  const view = render(<ReservationAllergySelect {...props} accountId="account" />)
  await startAdding()
  view.rerender(<ReservationAllergySelect {...props} accountId="other" />)
  await startAdding()
  await act(async () => { stale.reject(new Error('old')) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('combobox', { name: 'アレルギー' })).toHaveProperty('disabled', true)
  await act(async () => { fresh.resolve({ success: true, data: { version: 4 } }) })
  expect(change).toHaveBeenCalledExactlyOnceWith([{ kind: 'option', value: 'キウイ' }])
})
it('保存を待つ間に同じ候補が選択済みになっても重複しない', async () => {
  const pending = deferred<{ success: boolean; data: { version: number } }>()
  net.save.mockReturnValueOnce(pending.promise)
  const change = vi.fn(), props = { accountId: 'account', role: 'owner', onChange: change }
  const view = render(<ReservationAllergySelect {...props} values={[]} />)
  await startAdding()
  view.rerender(<ReservationAllergySelect {...props} values={[{ kind: 'option', value: 'キウイ' }]} />)
  await act(async () => { pending.resolve({ success: true, data: { version: 4 } }) })
  expect(change).not.toHaveBeenCalled()
})
it('描画が更新される前の連続クリックでも候補を1回だけ保存する', async () => {
  net.save.mockReturnValueOnce(new Promise(() => {}))
  render(<Sample role="admin" />)
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect(box).toHaveProperty('disabled', false))
  fireEvent.focus(box); fireEvent.change(box, { target: { value: 'キウイ' } })
  const button = screen.getByRole('button', { name: '「キウイ」を候補に追加' })
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(net.save).toHaveBeenCalledTimes(1)
})

function ErrorSample() {
  const errors = useSaveFormErrors()
  const [values, setValues] = useState<RestaurantReservationAllergy[]>([])
  return <SaveErrorScope errors={errors}>
    <button onClick={() => errors.capture({ status: 422, fields: { allergies: '候補を選び直してください。' } })}>エラーを受ける</button>
    <ReservationAllergySelect accountId="account" role="owner" values={values} onChange={setValues} />
  </SaveErrorScope>
}
it('候補追加で選択が変わったときも保存エラーを消す', async () => {
  render(<ErrorSample />)
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect(box).toHaveProperty('disabled', false))
  fireEvent.click(screen.getByRole('button', { name: 'エラーを受ける' }))
  expect(await screen.findByText('候補を選び直してください。')).toBeTruthy()
  await startAdding()
  await waitFor(() => expect(screen.queryByText('候補を選び直してください。')).toBeNull())
})

it('LINE未連携のスタッフも予約固有のその他は記録でき、共通候補へ送らない', () => {
  const change = vi.fn()
  render(<ReservationAllergySelect accountId={null} role="staff" values={[]} onChange={change} />)
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  fireEvent.focus(box)
  expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(8)
  fireEvent.change(box, { target: { value: 'キウイ' } })
  const button = screen.getByRole('button', { name: '「その他：キウイ」として追加' })
  expect(button).toHaveProperty('disabled', false)
  fireEvent.click(button)
  expect(change).toHaveBeenCalledExactlyOnceWith([{ kind: 'other', value: 'キウイ' }])
  expect(net.read).not.toHaveBeenCalled(); expect(net.save).not.toHaveBeenCalled()
})
it('スタッフの予約固有のその他も描画前の連打で重複しない', () => {
  const change = vi.fn()
  render(<ReservationAllergySelect accountId={null} role="staff" values={[]} onChange={change} />)
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  fireEvent.focus(box); fireEvent.change(box, { target: { value: 'キウイ' } })
  const button = screen.getByRole('button', { name: '「その他：キウイ」として追加' })
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(change).toHaveBeenCalledExactlyOnceWith([{ kind: 'other', value: 'キウイ' }])
})
