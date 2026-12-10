// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RestaurantReservationAllergy } from '@line-crm/shared'
import ReservationAllergySelect from './reservation-allergy-select'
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
  fireEvent.click(screen.getByRole('button',{name:'読み直す'}));await field()
})
it('共有候補の保存失敗は未選択のまま最新候補を取得して再試行する',async()=>{
  settings.saveAllergyOptions.mockRejectedValueOnce(new Error('conflict'))
  render(<Form role="owner"/>);await createOther()
  await screen.findByRole('alert');expect(document.querySelector('output')?.textContent).toBe('[]')
  settings.getAllergyOptions.mockResolvedValue({success:true,data:{options:['卵','乳','見本 更新'],version:5}})
  fireEvent.click(screen.getByRole('button',{name:'読み直す'}));await createOther()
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
  expect(screen.getByRole('combobox').hasAttribute('disabled')).toBe(true)
  expect(settings.saveAllergyOptions).not.toHaveBeenCalled()
})
