// @vitest-environment happy-dom
import React from 'react'
import { cleanup,render,screen,waitFor } from '@testing-library/react'
import { afterEach,expect,it,vi } from 'vitest'
const list=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/api/helpers/gap1',()=>({lineSenderApi:{list}}))
import SenderSelect from './sender-select'
afterEach(()=>{cleanup();vi.resetAllMocks()})
it('使わない送り手の予約を開いても控えを消さず、新しい一覧に無くても名前を見せる',async()=>{
 list.mockResolvedValue({success:true,data:[]})
 const change=vi.fn(),resolved=vi.fn()
 render(<SenderSelect accountId="a" value="retired-selection" onChange={change} onResolved={resolved} preservedSender={{id:'retired-selection',name:'予約した担当'}} />)
 await waitFor(()=>expect(screen.getByLabelText('お客さまに表示する送り手').textContent).toBe('予約した担当'))
 expect(change).not.toHaveBeenCalled();expect(resolved).toHaveBeenLastCalledWith({name:'予約した担当'})
})
it('送り手一覧の取得失敗でも保存した控えを保ち、理由を知らせる',async()=>{
 list.mockRejectedValue(new Error('temporary'))
 const change=vi.fn()
 render(<SenderSelect accountId="a" value="saved" onChange={change} preservedSender={{id:'saved',name:'保存した担当'}} />)
 await waitFor(()=>expect(screen.getByText('送り手の一覧を読み込めませんでした。保存した送り手で送ります。')).toBeTruthy())
 expect(change).not.toHaveBeenCalled();expect(screen.getByLabelText('お客さまに表示する送り手').textContent).toBe('保存した担当')
})
