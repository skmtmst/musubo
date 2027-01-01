// @vitest-environment happy-dom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {EditReservationDialog,InboundTrialDialog} from './dialogs'
import {reservation} from '../booking-kit/test-data'
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, accountSettings: { ...actual.api.accountSettings, getAllergyOptions: vi.fn(async () => ({ success:true, data:{version:1,options:['卵','乳']} })) } } } })
afterEach(cleanup)
it('OP-R05 日時を変えず保存しても端末の時間帯で予約を動かさない', async()=>{
 const onSave=vi.fn()
 render(<EditReservationDialog accountId="account-1" reservation={reservation('synthetic',{customer_name:'人工のお客さま',starts_at:'2026-10-20T09:00:00.000Z',ends_at:'2026-10-20T11:00:00.000Z'})} tables={[]} courses={[]} busy={false} canWrite onClose={()=>{}} onSave={onSave} onCancelReservation={()=>{}} onRestore={()=>{}}/>)
 const save=screen.getByRole('button',{name:'保存する'})
 expect(save.querySelectorAll('svg.lucide-check')).toHaveLength(1)
 fireEvent.click(save)
 await waitFor(()=>expect(onSave).toHaveBeenCalledTimes(1))
 expect(onSave.mock.calls[0][0]).toMatchObject({startsAt:'2026-10-20T09:00:00.000Z',endsAt:'2026-10-20T11:00:00.000Z'})
})
it.each([false,true])('受信の取り込み印を残し、処理中は送信しない（busy=%s）',busy=>{
 const onSubmit=vi.fn()
 render(<InboundTrialDialog open busy={busy} onClose={()=>{}} onSubmit={onSubmit}/>)
 const submit=screen.getByRole('button',{name:'受信として取り込む'})
 expect(submit.querySelectorAll('svg.lucide-download')).toHaveLength(1)
 expect(submit.hasAttribute('disabled')).toBe(busy)
 if(busy) fireEvent.click(submit)
 expect(onSubmit).not.toHaveBeenCalled()
})

it('古い自由記述をそのまま残し、選んだ候補と一緒に保存する', async()=>{
 const onSave=vi.fn().mockResolvedValue({})
 render(<EditReservationDialog reservation={reservation('legacy',{customer_name:'見本',allergy_note:'えび、調味料'})} accountId="acc" staffRole="staff" tables={[]} courses={[]} busy={false} canWrite onClose={()=>{}} onSave={onSave} onCancelReservation={()=>{}} onRestore={()=>{}}/>)
 const field=screen.getByRole('combobox',{name:'アレルギー'}) as HTMLInputElement
 await waitFor(()=>expect(field.disabled).toBe(false))
 fireEvent.focus(field)
 fireEvent.click(screen.getByRole('option',{name:'卵'}))
 fireEvent.click(screen.getByRole('button',{name:'保存する'}))
 await waitFor(()=>expect(onSave).toHaveBeenCalledWith(expect.objectContaining({allergies:[{kind:'other',value:'えび、調味料'},{kind:'option',value:'卵'}]})))
 expect(onSave.mock.calls[0][0]).not.toHaveProperty('allergyNote')
})

it('アレルギーだけ変更して閉じると破棄を確認する', async()=>{
 const onClose=vi.fn()
 render(<EditReservationDialog reservation={reservation('dirty',{customer_name:'見本'})} accountId="acc" staffRole="staff" tables={[]} courses={[]} busy={false} canWrite onClose={onClose} onSave={vi.fn()} onCancelReservation={()=>{}} onRestore={()=>{}}/>)
 const field=screen.getByRole('combobox',{name:'アレルギー'}) as HTMLInputElement
 await waitFor(()=>expect(field.disabled).toBe(false))
 fireEvent.focus(field)
 fireEvent.click(screen.getByRole('option',{name:'卵'}))
 fireEvent.click(screen.getByRole('button',{name:'キャンセル'}))
 expect(await screen.findByText('保存していない変更があります')).toBeTruthy()
 expect(onClose).not.toHaveBeenCalled()
})

it('閲覧のみではアレルギーを値として表示し、選択操作を隠す',()=>{
 render(<EditReservationDialog reservation={reservation('viewer',{customer_name:'見本',allergy_note:'えび'})} accountId="acc" staffRole="viewer" tables={[]} courses={[]} busy={false} canWrite={false} onClose={()=>{}} onSave={vi.fn()} onCancelReservation={()=>{}} onRestore={()=>{}}/>)
 expect((screen.getByLabelText('アレルギー') as HTMLInputElement).value).toContain('えび')
 expect(screen.queryByRole('combobox',{name:'アレルギー'})).toBeNull()
})
