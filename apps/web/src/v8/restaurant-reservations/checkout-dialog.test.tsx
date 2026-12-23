// @vitest-environment happy-dom
import React from 'react'
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {ApiError} from '@/lib/api'
import {CheckoutDialog} from './checkout-dialog'
afterEach(cleanup)
it('小数は保存せず、0円は入力済みの金額として送る',async()=>{
 const save=vi.fn().mockResolvedValue(undefined),close=vi.fn()
 render(<CheckoutDialog description="見本さま・2名" canWrite onClose={close} onSave={save}/> )
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'1.5'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(save).not.toHaveBeenCalled()
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'0'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(save).toHaveBeenCalledWith(0,expect.any(String));expect(close).toHaveBeenCalledTimes(1)
})
it('応答喪失時は金額を保ち、同じ依頼IDで再試行する',async()=>{
 const save=vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValue(undefined),close=vi.fn()
 render(<CheckoutDialog description="見本さま" canWrite onClose={close} onSave={save}/> )
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'8600'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(close).not.toHaveBeenCalled();expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('8600')
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);expect(close).toHaveBeenCalledTimes(1)
})
it('権限が無くなったら退店を保存しない',async()=>{
 const save=vi.fn(),props={description:'見本さま',canWrite:true,onClose:vi.fn(),onSave:save}
 const view=render(<CheckoutDialog {...props}/>)
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'8600'}})
 view.rerender(<CheckoutDialog {...props} canWrite={false}/>)
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(save).not.toHaveBeenCalled()
})
it('閉じた窓の保存応答で次の窓を閉じない',async()=>{
 let resolve!:(value:unknown)=>void
 const save=vi.fn(()=>new Promise(done=>{resolve=done})),close=vi.fn()
 const view=render(<CheckoutDialog description="見本さま" canWrite onClose={close} onSave={save}/> )
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'8600'}})
 fireEvent.click(screen.getByRole('button',{name:'退店にする'}))
 view.unmount()
 await act(async()=>resolve(undefined))
 expect(close).not.toHaveBeenCalled()
})
it.each([
 {status:400,key:'checkoutAmount',reason:'金額は0〜100,000,000円の整数で入れてください。'},
 {status:422,key:'checkout_amount',reason:'お会計の金額を入れてください。'},
])('APIの$statusの欄の理由を金額へ結び付け、直して再保存できる',async({status,key,reason})=>{
 const save=vi.fn().mockRejectedValueOnce(new ApiError(status,'入力を確認してください',undefined,undefined,undefined,undefined,{[key]:reason})).mockResolvedValue(undefined),close=vi.fn()
 render(<CheckoutDialog description="見本さま" canWrite onClose={close} onSave={save} onReload={vi.fn()}/> )
 const input=screen.getByRole('textbox') as HTMLInputElement
 fireEvent.change(input,{target:{value:'8600'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 const fieldError=screen.getByRole('alert')
 expect(fieldError.textContent).toBe(reason)
 expect(input.getAttribute('aria-invalid')).toBe('true')
 expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(fieldError.id)
 expect(input.value).toBe('8600');expect(close).not.toHaveBeenCalled()
 expect(screen.queryByRole('button',{name:'読み直す'})).toBeNull()
 fireEvent.change(input,{target:{value:'9000'}})
 expect(screen.queryByText(reason)).toBeNull()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(save).toHaveBeenLastCalledWith(9000,expect.any(String));expect(close).toHaveBeenCalledTimes(1)
})
it('金額へ結び付かない欄の理由は上の知らせに残す',async()=>{
 const save=vi.fn().mockRejectedValue(new ApiError(422,'入力を確認してください',undefined,undefined,undefined,undefined,{storeId:'店舗を確認してください。'}))
 render(<CheckoutDialog description="見本さま" canWrite onClose={vi.fn()} onSave={save} onReload={vi.fn()}/> )
 const input=screen.getByRole('textbox') as HTMLInputElement
 fireEvent.change(input,{target:{value:'8600'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(screen.getByRole('alert')).toBeTruthy()
 expect(screen.getByRole('button',{name:'読み直す'})).toBeTruthy()
 expect(input.getAttribute('aria-invalid')).not.toBe('true')
})
it('金額のスタンプがある409は欄の誤りにせず再保存を止める',async()=>{
 const save=vi.fn().mockRejectedValue(new ApiError(409,'先に管理者へスタンプの訂正を依頼してください',undefined,undefined,undefined,undefined,{checkoutAmount:'スタンプを確認してください。'})),reload=vi.fn(),close=vi.fn()
 render(<CheckoutDialog description="見本さま" canWrite onClose={close} onSave={save} onReload={reload}/> )
 const input=screen.getByRole('textbox') as HTMLInputElement
 fireEvent.change(input,{target:{value:'8600'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(screen.getByRole('alert')).toBeTruthy()
 expect(input.disabled).toBe(true)
 expect((screen.getByRole('button',{name:'退店にする'}) as HTMLButtonElement).disabled).toBe(true)
 fireEvent.click(screen.getByRole('button',{name:'退店にする'}))
 expect(save).toHaveBeenCalledTimes(1);expect(close).not.toHaveBeenCalled()
 fireEvent.click(screen.getByRole('button',{name:'読み直す'}))
 expect(reload).toHaveBeenCalledTimes(1)
})
it('台帳を読み直している間（canWrite が一時的に false）も金額は打てて、読み終われば退店にできる',async()=>{
 const save=vi.fn().mockResolvedValue(undefined),close=vi.fn(),props={description:'見本さま',onClose:close,onSave:save}
 const view=render(<CheckoutDialog {...props} canWrite={false}/>)
 const field=screen.getByRole('textbox') as HTMLInputElement
 expect(field.disabled).toBe(false)
 fireEvent.change(field,{target:{value:'8600'}})
 expect(field.value).toBe('8600')
 expect((screen.getByRole('button',{name:'退店にする'}) as HTMLButtonElement).disabled).toBe(true)
 view.rerender(<CheckoutDialog {...props} canWrite/>)
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(save).toHaveBeenCalledWith(8600,expect.any(String))
})
it('お会計が空欄でも退店できる（金額は送らない。12/21 Masato 決定 R9）',async()=>{
 const save=vi.fn().mockResolvedValue(undefined),close=vi.fn()
 render(<CheckoutDialog description="見本さま・2名" canWrite onClose={close} onSave={save}/> )
 expect(screen.getByText('任意')).toBeTruthy()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'退店にする'})))
 expect(save).toHaveBeenCalledWith(undefined,expect.any(String));expect(close).toHaveBeenCalledTimes(1)
})
