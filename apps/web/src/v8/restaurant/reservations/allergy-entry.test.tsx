// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ReservationCreateDialog from '../front-desk/reservation-create-dialog'
import WalkInDialog from '../front-desk/walk-in-dialog'
import PhoneReservation from './phone'
import { EditReservationDialog } from './dialogs'
import { reservation, tables } from '../booking-kit/test-data'
const mocks = vi.hoisted(() => ({ create: vi.fn(), read: vi.fn(), options: vi.fn(), availability: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: {
  openingHours: async () => ({ data: { hours: Array.from({length:7}, (_,weekday) => ({weekday,periods:[{opensAt:'00:00',closesAt:'23:59'}]})) } }),
  reservationsDay: async () => ({ data: { reservations: [] } }), customerSearch: async () => ({ data: [] }),
  createReservation: mocks.create, seatAvailability: mocks.availability, postSeatVisitMark: async()=>({success:true}),
} }))
vi.mock('@/lib/api/helpers/reservation-board',()=>({reservationBoardApi:{floors:async()=>({data:[]})}}))
vi.mock('@/contexts/account-context',()=>({useAccount:()=>({selectedAccountId:'account-1',accounts:[]})}))
vi.mock('next/navigation',()=>({useRouter:()=>({push(){},replace(){}}),usePathname:()=>'/restaurant-test/reservations',useSearchParams:()=>new URLSearchParams()}))
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), api: { accountSettings: { getAllergyOptions: mocks.options } } }))
beforeEach(() => {
  vi.useFakeTimers({toFake:['Date']}); vi.setSystemTime(new Date('2026-12-11T12:00:00+09:00'))
  mocks.options.mockResolvedValue({success:true,data:{version:1,options:['卵','乳','見本 食材']}})
  mocks.create.mockResolvedValue({success:true,data:{id:'new',tableId:'t3',lineNotice:{sent:false}}})
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks() })
async function selectEgg() {
  const field = await screen.findByRole('combobox', { name: 'アレルギー' })
  await waitFor(() => expect(field.hasAttribute('disabled')).toBe(false))
  fireEvent.click(field)
  fireEvent.click(await screen.findByRole('option', {name:'卵',exact:true}))
  fireEvent.keyDown(field,{key:'Escape'})
}
it.each(['phone','walk_in'] as const)('%sの入口で候補を選び構造化した値を保存する', async route => {
  render(<ReservationCreateDialog open accountId="account-1" allergyAccountId="store-account" storeId="store-1" staffRole="owner" tables={tables} preset={{date:'2026-12-11',time:'18:30',tableId:'t3',route}} onClose={() => {}} />)
  fireEvent.change(screen.getByLabelText('お名前'),{target:{value:'見本 予約'}})
  await selectEgg()
  const submit=screen.getByRole('button',{name:'予約を入れる',exact:true})
  await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false)); fireEvent.click(submit)
  await waitFor(() => expect(mocks.create).toHaveBeenCalledWith('account-1',expect.objectContaining({allergies:[{kind:'option',value:'卵'}]})))
  expect(mocks.create.mock.calls[0][1]).not.toHaveProperty('allergyNote')
})
it('編集で保存した選択を読み直しても保ち、旧自由記入も消さない', async () => {
  const initial=reservation('r1',{allergy_note:'調味料',allergies:null})
  const save=vi.fn()
  const props={tables,courses:[],busy:false,canWrite:true,allergyAccountId:'store-account',staffRole:'owner',onClose:()=>{},onSave:save,onCancelReservation:()=>{},onRestore:()=>{}}
  const view=render(<EditReservationDialog accountId="account-1" {...props} reservation={initial} />)
  await selectEgg(); fireEvent.click(screen.getByRole('button',{name:'保存する'}))
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({allergies:[{kind:'other',value:'調味料'},{kind:'option',value:'卵'}]})))
  expect(save.mock.calls[0][0]).not.toHaveProperty('allergyNote')
  view.unmount()
  render(<EditReservationDialog accountId="account-1" {...props} reservation={{...initial,allergies:save.mock.calls[0][0].allergies}} />)
  expect(screen.getByText('卵')).toBeTruthy(); expect(screen.getByText('その他：調味料')).toBeTruthy()
})
it('閲覧のみの編集では候補を選べず保存操作もない', () => {
  render(<EditReservationDialog accountId="account-1" reservation={reservation('r1',{allergies:[{kind:'option',value:'卵'}]})} tables={tables} courses={[]} busy={false} canWrite={false} onClose={()=>{}} onSave={vi.fn()} onCancelReservation={()=>{}} onRestore={()=>{}} />)
  expect(screen.getByDisplayValue('卵')).toBeTruthy()
  expect(screen.queryByRole('combobox',{name:'アレルギー'})).toBeNull()
  expect(screen.queryByRole('button',{name:'保存する'})).toBeNull()
})

it('ダッシュボードのウォークインでも候補を保存する',async()=>{
  render(<WalkInDialog open staffRole="owner" accountId="account-1" allergyAccountId="store-account" storeId="store-1" tables={tables} onClose={()=>{}} onSaved={()=>{}} />)
  await selectEgg()
  const submit=screen.getByRole('button',{name:'入店にする'})
  await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));fireEvent.click(submit)
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith('account-1',expect.objectContaining({allergies:[{kind:'option',value:'卵'}]})))
})
it('電話予約の専用画面も候補と特記事項を別々に保存する',async()=>{
  const save=vi.fn().mockResolvedValue(false)
  render(<PhoneReservation allergyAccountId="store-account" accountStyle="restaurant" staffRole="owner" storeId="store-1" storeName="見本 店舗" tables={tables} menuItems={[]} busy={false} preset={{date:new Date('2026-12-11T00:00:00+09:00'),time:'18:30'}} onBack={()=>{}} onSave={save}/> )
  fireEvent.click(screen.getByRole('button',{name:'LINE 未連携の電話番号'}))
  fireEvent.change(screen.getByLabelText('お名前'),{target:{value:'見本 予約'}})
  await selectEgg()
  fireEvent.change(screen.getByLabelText('特記事項（記念日など）'),{target:{value:'見本 記念日'}})
  const submit=screen.getByRole('button',{name:'台帳に入れる'})
  await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));fireEvent.click(submit)
  await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({allergies:[{kind:'option',value:'卵'}],note:'見本 記念日'})))
})
it.each(['phone','walk_in'] as const)('閲覧のみは%sでも候補も保存も使えない',async route=>{
  render(<ReservationCreateDialog open accountId="account-1" allergyAccountId="store-account" storeId="store-1" staffRole="viewer" tables={tables} preset={{route}} onClose={()=>{}} />)
  expect(screen.queryByRole('combobox',{name:'アレルギー'})).toBeNull()
  expect(screen.getByDisplayValue('未設定')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'予約を入れる',exact:true}))
  expect(mocks.create).not.toHaveBeenCalled()
})

it('編集でアレルギーを変更しなければ旧メモを書き直さない',async()=>{
  const save=vi.fn()
  render(<EditReservationDialog accountId="account-1" allergyAccountId="store-account" staffRole="owner" reservation={reservation('r1',{allergy_note:'旧記入',allergies:null})} tables={tables} courses={[]} busy={false} canWrite onClose={()=>{}} onSave={save} onCancelReservation={()=>{}} onRestore={()=>{}} />)
  fireEvent.click(screen.getByRole('button',{name:'保存する'}))
  await waitFor(()=>expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0][0]).not.toHaveProperty('allergies')
  expect(save.mock.calls[0][0]).not.toHaveProperty('allergyNote')
})
it('候補は要求元とは異なる店舗のLINEアカウントから取得する',async()=>{
  render(<ReservationCreateDialog open accountId="request-account" allergyAccountId="store-account" storeId="store-1" staffRole="owner" tables={tables} onClose={()=>{}} />)
  await waitFor(()=>expect(mocks.options).toHaveBeenCalledWith('store-account'))
  expect(mocks.options).not.toHaveBeenCalledWith('request-account')
})
it('LINE未連携店舗の予約には要求元の独自候補を出さない',async()=>{
  render(<ReservationCreateDialog open accountId="request-account" allergyAccountId={null} storeId="store-1" staffRole="owner" tables={tables} onClose={()=>{}} />)
  fireEvent.click(screen.getByRole('combobox',{name:'アレルギー'}))
  expect(screen.getByRole('option',{name:'卵'})).toBeTruthy()
  expect(screen.queryByRole('option',{name:'見本 食材'})).toBeNull()
  expect(mocks.options).not.toHaveBeenCalled()
  expect(screen.getByText(/LINE未連携の店舗では/)).toBeTruthy()
})

it('アレルギーの保存拒否は選択を残してその欄へ理由を出す',async()=>{
  const {ApiError}=await import('@/lib/api')
  mocks.create.mockRejectedValueOnce(new ApiError(400,'入力を確認してください',undefined,undefined,undefined,undefined,{allergies:'候補を確認してください。'}))
  render(<ReservationCreateDialog open accountId="account-1" allergyAccountId="store-account" storeId="store-1" staffRole="owner" tables={tables} preset={{date:'2026-12-11',time:'18:30',tableId:'t3'}} onClose={()=>{}} />)
  fireEvent.change(screen.getByLabelText('お名前'),{target:{value:'見本 予約'}});await selectEgg()
  const submit=screen.getByRole('button',{name:'予約を入れる',exact:true})
  await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));fireEvent.click(submit)
  await screen.findByText('候補を確認してください。')
  expect(screen.getByRole('combobox',{name:'アレルギー'}).getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText('卵')).toBeTruthy()
})
it.each(['create','edit','walk_in'] as const)('%sで選んで閉じると破棄を確認し編集を続けられる',async entry=>{
  const close=vi.fn()
  if(entry==='create')render(<ReservationCreateDialog open accountId="account-1" allergyAccountId="store-account" storeId="store-1" staffRole="owner" tables={tables} onClose={close} />)
  else if(entry==='walk_in')render(<WalkInDialog open accountId="account-1" allergyAccountId="store-account" storeId="store-1" staffRole="owner" tables={tables} onClose={close} onSaved={()=>{}} />)
  else render(<EditReservationDialog accountId="account-1" allergyAccountId="store-account" staffRole="owner" reservation={reservation('r1')} tables={tables} courses={[]} busy={false} canWrite onClose={close} onSave={vi.fn()} onCancelReservation={()=>{}} onRestore={()=>{}} />)
  await selectEgg();fireEvent.click(screen.getByRole('button',{name:'キャンセル',exact:true}))
  await screen.findByRole('dialog',{name:'保存していない変更があります'})
  expect(close).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'編集を続ける'}))
  expect(await screen.findByRole('button',{name:'「卵」を外す'})).toBeTruthy();expect(close).not.toHaveBeenCalled()
})
it('枠だけ押さえる場合もアレルギーとメモを分けて送る',async()=>{
  const save=vi.fn().mockResolvedValue(false)
  render(<PhoneReservation allergyAccountId="store-account" accountStyle="restaurant" staffRole="owner" storeId="store-1" storeName="見本 店舗" tables={tables} menuItems={[]} busy={false} preset={{hold:true,date:new Date('2026-12-11T00:00:00+09:00'),time:'18:30'}} onBack={()=>{}} onSave={save}/> )
  await selectEgg()
  const submit=screen.getByRole('button',{name:'枠を押さえる',exact:true})
  await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));fireEvent.click(submit)
  await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({kind:'hold',allergies:[{kind:'option',value:'卵'}]})))
})

it.each([false,true])('電話画面の入力エラーは欄に出し選択を保つ（枠押さえ=%s）',async hold=>{
  const {ApiError}=await import('@/lib/api')
  const save=vi.fn().mockRejectedValue(new ApiError(400,'入力を確認してください。',undefined,undefined,undefined,undefined,{allergies:'予約の候補を確認してください。',note:'特記事項を確認してください。'}))
  render(<PhoneReservation allergyAccountId="store-account" accountStyle="restaurant" staffRole="owner" storeId="store-1" storeName="見本 店舗" tables={tables} menuItems={[]} busy={false} preset={{hold,date:new Date('2026-12-11T00:00:00+09:00'),time:'18:30'}} onBack={()=>{}} onSave={save}/> )
  if(!hold){fireEvent.click(screen.getByRole('button',{name:'LINE 未連携の電話番号'}));fireEvent.change(screen.getByLabelText('お名前'),{target:{value:'見本 予約'}})}
  await selectEgg();fireEvent.change(screen.getByLabelText('特記事項（記念日など）'),{target:{value:'見本 記念日'}})
  fireEvent.click(screen.getByRole('button',{name:hold?'枠を押さえる':'台帳に入れる',exact:true}))
  await screen.findByText('予約の候補を確認してください。')
  expect(screen.getByRole('combobox',{name:'アレルギー'}).getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByLabelText('特記事項（記念日など）').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByDisplayValue('見本 記念日')).toBeTruthy()
  expect(screen.getByRole('button',{name:'「卵」を外す'})).toBeTruthy()
})
it('閲覧のみのウォークインでは権限の理由を表示し候補を読まない',async()=>{
  const {PERMISSION_LOCK_REASON}=await import('@/components/shared/permission-lock')
  render(<WalkInDialog open accountId="account-1" allergyAccountId="store-account" storeId="store-1" staffRole="viewer" tables={tables} onClose={()=>{}} onSaved={()=>{}} />)
  await act(async()=>{await Promise.resolve()})
  expect(mocks.options).not.toHaveBeenCalled()
  const button=screen.getByRole('button',{name:'入店にする'})
  fireEvent.focus(button)
  expect(await screen.findByRole('tooltip')).toBeTruthy()
  expect(screen.getByRole('tooltip').textContent).toContain(PERMISSION_LOCK_REASON.viewer)
})

it.each(['throw', 'result'] as const)('卓の重なりを直しても選んだアレルギーと旧記入を保存する（%s）', async route => {
  const { ApiError } = await import('@/lib/api')
  const initial = reservation('r1', { allergy_note: '調味料', allergies: null })
  const error = new ApiError(409, '卓が重なっています', 'table_conflict')
  const save = vi.fn().mockImplementationOnce(() => route === 'throw'
    ? Promise.reject(error) : Promise.resolve({ saved: false, inputError: error }))
    .mockResolvedValue({ saved: true })
  mocks.availability.mockResolvedValue({ success: true, data: {
    storeId: initial.store_id, startsAt: initial.starts_at, endsAt: initial.ends_at,
    guestCount: initial.guest_count,
    tables: [{ id: tables[1].id, label: tables[1].label, minCapacity: 1, maxCapacity: 2 }],
  } })
  render(<EditReservationDialog accountId="request-account" allergyAccountId="store-account" staffRole="owner"
    reservation={initial} tables={tables} courses={[]} busy={false} canWrite
    onClose={() => {}} onSave={save} onCancelReservation={() => {}} onRestore={() => {}} />)
  await selectEgg()
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByRole('button', { name: 'T2・2人卓' })
  expect(screen.getByLabelText('卓').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('button', { name: '「卵」を外す' })).toBeTruthy()
  expect(mocks.options).toHaveBeenCalledWith('store-account')
  expect(mocks.availability).toHaveBeenCalledWith('request-account', expect.objectContaining({ excludeReservationId: initial.id }))
  fireEvent.click(screen.getByRole('button', { name: 'T2・2人卓' }))
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    tableId: tables[1].id,
    allergies: [{ kind: 'other', value: '調味料' }, { kind: 'option', value: '卵' }],
  }))
  expect(save.mock.calls[1][0]).not.toHaveProperty('allergyNote')
})
