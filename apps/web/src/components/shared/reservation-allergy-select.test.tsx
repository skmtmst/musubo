// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RestaurantReservationAllergy } from '@line-crm/shared'
import ReservationAllergySelect from './reservation-allergy-select'
import { SaveErrorScope, useSaveFormErrors } from './save-form-errors'
const settings = vi.hoisted(() => ({ getAllergyOptions:vi.fn(), saveAllergyOptions:vi.fn() }))
vi.mock('@/lib/api', () => ({api:{accountSettings:settings}}))
beforeEach(() => {
  settings.getAllergyOptions.mockResolvedValue({success:true,data:{options:['卵','乳'],version:3}})
  settings.saveAllergyOptions.mockResolvedValue({success:true,data:{version:4}})
})
afterEach(() => { cleanup(); vi.clearAllMocks() })
function Form({role='staff',accountId='a'}:{role?:string;accountId?:string|null}) {
  const [values,setValues]=useState<RestaurantReservationAllergy[]>([])
  return <><ReservationAllergySelect accountId={accountId} role={role} values={values} onChange={setValues} /><output>{JSON.stringify(values)}</output></>
}
async function field() {
  const input=screen.getByRole('combobox',{name:'アレルギー'})
  await waitFor(() => expect(input.hasAttribute('disabled')).toBe(false))
  return input
}
async function createOther(value='見本 食材') {
  const input=await field();fireEvent.change(input,{target:{value}})
  fireEvent.click(await screen.findByRole('button',{name:/として追加|を候補に追加/}))
}
it('スタッフの候補外は予約だけのその他として記録し重複させない',async()=>{
  render(<Form />);await createOther()
  fireEvent.change(await field(),{target:{value:'見本 食材'}})
  expect(screen.queryByRole('button',{name:/として追加/})).toBeNull()
  expect(document.querySelector('output')?.textContent).toBe('[{"kind":"other","value":"見本 食材"}]')
  expect(settings.saveAllergyOptions).not.toHaveBeenCalled()
})
it('管理者は現在の候補と版を使って共有候補を追加する',async()=>{
  render(<Form role="admin"/>);await createOther()
  await waitFor(()=>expect(document.querySelector('output')?.textContent).toContain('"kind":"option"'))
  expect(settings.saveAllergyOptions).toHaveBeenCalledWith('a',['卵','乳','見本 食材'],3)
})
it('読込失敗を標準候補へ置換せず読み直せる',async()=>{
  settings.getAllergyOptions.mockRejectedValueOnce(new Error('failure'))
  render(<Form />)
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.getByRole('combobox').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'もう一度読み込む'}));await field()
})
it('共有候補の保存失敗は未選択のまま最新候補を取得して再試行する',async()=>{
  settings.saveAllergyOptions.mockRejectedValueOnce(new Error('conflict'))
  render(<Form role="owner"/>);await createOther()
  await screen.findByRole('alert');expect(document.querySelector('output')?.textContent).toBe('[]')
  settings.getAllergyOptions.mockResolvedValue({success:true,data:{options:['卵','乳','見本 更新'],version:5}})
  fireEvent.click(screen.getByRole('button',{name:'もう一度読み込む'}));await createOther()
  await waitFor(()=>expect(settings.saveAllergyOptions).toHaveBeenLastCalledWith('a',['卵','乳','見本 更新','見本 食材'],5))
})
it('アカウントを切り替えた後に届いた古い候補を使わない',async()=>{
  let resolve!:(value:unknown)=>void
  settings.getAllergyOptions.mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
  const view=render(<Form/>);await waitFor(()=>expect(resolve).toBeTruthy())
  view.rerender(<Form accountId="b"/>);const input=await field()
  await act(async()=>resolve({success:true,data:{options:['古い候補'],version:1}}))
  fireEvent.click(input);expect(screen.queryByRole('option',{name:'古い候補'})).toBeNull()
  expect(screen.getByRole('option',{name:'卵'})).toBeTruthy()
})
it('LINE未連携は標準候補を使い共有候補への追加を案内する',async()=>{
  render(<Form role="owner" accountId={null}/>);fireEvent.click(await field())
  expect(screen.getByRole('option',{name:'卵'})).toBeTruthy()
  expect(settings.getAllergyOptions).not.toHaveBeenCalled()
  expect(screen.getByText(/LINE未連携の店舗では/)).toBeTruthy()
})
it('閲覧のみは選択も候補追加もできない',()=>{
  render(<Form role="viewer"/>)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.getByDisplayValue('未設定')).toBeTruthy()
  expect(settings.saveAllergyOptions).not.toHaveBeenCalled()
})

it.each(['viewer',null,undefined])('権限%sでは候補を取得せず付いている値だけ表示する',async role=>{
  settings.getAllergyOptions.mockRejectedValue(new Error('403'))
  render(<ReservationAllergySelect accountId="a" role={role} values={[{kind:'option',value:'卵'}]} onChange={vi.fn()} />)
  await act(async()=>{await Promise.resolve()})
  expect(settings.getAllergyOptions).not.toHaveBeenCalled()
  expect(screen.getByDisplayValue('卵')).toBeTruthy()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})
it('閲覧権限へ切り替わった後は候補の取得失敗を表示しない',async()=>{
  let reject!:(reason:unknown)=>void
  settings.getAllergyOptions.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail}))
  const props={accountId:'a',values:[] as RestaurantReservationAllergy[],onChange:vi.fn()}
  const view=render(<ReservationAllergySelect {...props} role="owner" />)
  await waitFor(()=>expect(reject).toBeTruthy())
  view.rerender(<ReservationAllergySelect {...props} role="viewer" />)
  await act(async()=>reject(new Error('403')))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(settings.getAllergyOptions).toHaveBeenCalledTimes(1)
})
it('共通候補32件の上限は追加要求を出さず理由を伝える',async()=>{
  settings.getAllergyOptions.mockResolvedValue({success:true,data:{version:9,options:Array.from({length:32},(_,i)=>`見本 候補${i}`)}})
  render(<Form role="owner" />);await createOther()
  expect(await screen.findByText('共通の候補は32件までです。')).toBeTruthy()
  expect(settings.saveAllergyOptions).not.toHaveBeenCalled()
  expect(screen.queryByRole('button',{name:'もう一度読み込む'})).toBeNull()
})

it.each(['owner','admin','staff'])('LINE未連携の%sもその予約だけのその他を入力できる',async role=>{
  render(<Form role={role} accountId={null}/>)
  await createOther('調味料')
  await waitFor(()=>expect(document.querySelector('output')?.textContent).toBe('[{"kind":"other","value":"調味料"}]'))
  expect(settings.getAllergyOptions).not.toHaveBeenCalled()
  expect(settings.saveAllergyOptions).not.toHaveBeenCalled()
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
it('候補の保存を待つ間は再送せず、成功時は最新の選択と変更先を使う', async () => {
  const pending = deferred<{ success: boolean; data: { version: number } }>()
  settings.saveAllergyOptions.mockReturnValueOnce(pending.promise)
  const oldChange = vi.fn(), nextChange = vi.fn()
  const view = render(<ReservationAllergySelect accountId="a" role="owner" values={[]} onChange={oldChange} />)
  await startAdding()
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  fireEvent.change(box, { target: { value: 'キウイ' } }); fireEvent.keyDown(box, { key: 'Enter' })
  expect(settings.saveAllergyOptions).toHaveBeenCalledTimes(1)
  view.rerender(<ReservationAllergySelect accountId="a" role="owner" values={[{ kind: 'option', value: '乳' }]} onChange={nextChange} />)
  await act(async () => { pending.resolve({ success: true, data: { version: 4 } }) })
  expect(oldChange).not.toHaveBeenCalled()
  expect(nextChange).toHaveBeenCalledExactlyOnceWith([{ kind: 'option', value: '乳' }, { kind: 'option', value: 'キウイ' }])
})
it.each(['unmount', 'switch-back'] as const)('%s後に届く候補保存の成功を選択へ反映しない', async mode => {
  const pending = deferred<{ success: boolean; data: { version: number } }>()
  settings.saveAllergyOptions.mockReturnValueOnce(pending.promise)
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
  settings.saveAllergyOptions.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise)
  const change = vi.fn(), props = { role: 'owner', values: [], onChange: change }
  const view = render(<ReservationAllergySelect {...props} accountId="a" />)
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
  settings.saveAllergyOptions.mockReturnValueOnce(pending.promise)
  const change = vi.fn(), props = { accountId: 'account', role: 'owner', onChange: change }
  const view = render(<ReservationAllergySelect {...props} values={[]} />)
  await startAdding()
  view.rerender(<ReservationAllergySelect {...props} values={[{ kind: 'option', value: 'キウイ' }]} />)
  await act(async () => { pending.resolve({ success: true, data: { version: 4 } }) })
  expect(change).not.toHaveBeenCalled()
})
it('描画が更新される前の連続クリックでも候補を1回だけ保存する', async () => {
  settings.saveAllergyOptions.mockReturnValueOnce(new Promise(() => {}))
  render(<Form role="admin" />)
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect(box).toHaveProperty('disabled', false))
  fireEvent.focus(box); fireEvent.change(box, { target: { value: 'キウイ' } })
  const button = screen.getByRole('button', { name: '「キウイ」を候補に追加' })
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(settings.saveAllergyOptions).toHaveBeenCalledTimes(1)
})

function ErrorSample() {
  const errors = useSaveFormErrors()
  const [values, setValues] = useState<RestaurantReservationAllergy[]>([])
  return <SaveErrorScope errors={errors}>
    <button onClick={() => errors.capture({ status: 422, fields: { allergies: '候補を選び直してください。' } })}>エラーを受ける</button>
    <ReservationAllergySelect accountId="a" role="owner" values={values} onChange={setValues} />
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
  expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(9)
  fireEvent.change(box, { target: { value: 'キウイ' } })
  const button = screen.getByRole('button', { name: '「その他：キウイ」として追加' })
  expect(button).toHaveProperty('disabled', false)
  fireEvent.click(button)
  expect(change).toHaveBeenCalledExactlyOnceWith([{ kind: 'other', value: 'キウイ' }])
  expect(settings.getAllergyOptions).not.toHaveBeenCalled(); expect(settings.saveAllergyOptions).not.toHaveBeenCalled()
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

it('確認済みのなしは未設定と分け、共有候補へ保存しない',async()=>{
 render(<Form role="owner"/>);await createOther('無し');
 await waitFor(()=>expect(document.querySelector('output')?.textContent).toBe('[{"kind":"option","value":"なし"}]'));
 expect(settings.saveAllergyOptions).not.toHaveBeenCalled();
});
it('読み取り表示でも確認済みのなしと未設定を区別する',()=>{
 render(<ReservationAllergySelect role="viewer" values={[{kind:'other',value:'無し'}]} onChange={vi.fn()}/>);
 expect(screen.getByDisplayValue('なし（確認済み）')).toBeTruthy();
});
