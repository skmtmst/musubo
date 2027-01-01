// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true}}
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,within,waitFor} from '@testing-library/react'
import {DEFAULT_CUSTOMER_LOOK} from '@line-crm/shared'
import CustomerLookPreview from './customer-look-preview'
import CustomerBookingPreview from './customer-booking-preview'
import {OverlayDepthContext} from './overlay-utils'
vi.mock('@/hooks/use-account-style',()=>({useAccountStyle:()=>({data:{style:'salon'},status:'ready',stale:false,reload:vi.fn()})}))
afterEach(cleanup)
test('予約タブは実際の流れを操作する見本を出し、タブを戻した時は最初からやり直す',()=>{
 const view=render(<CustomerLookPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店"/> )
 const original=screen.getByTitle('サロンの予約の見本')
 expect(original.getAttribute('src')).toBe('/customer-booking-preview/index.html')
 expect(screen.queryByText('ご希望の日時')).toBeNull()
 fireEvent.click(screen.getByRole('tab',{name:'予約の履歴'}))
 expect(screen.queryByTitle('サロンの予約の見本')).toBeNull()
 fireEvent.click(screen.getByRole('tab',{name:'予約',exact:true}))
 expect(screen.getByTitle('サロンの予約の見本')).not.toBe(original)
 view.rerender(<CustomerLookPreview look={{...DEFAULT_CUSTOMER_LOOK,preset:'natural'}} accountName="見本の店"/> )
 expect(screen.getByTitle('サロンの予約の見本')).toBeTruthy()
})

test('選んだ予約の種類を大きな窓と元の見本で共有し、閉じると元の操作へ戻れる',async()=>{
 render(<CustomerLookPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店"/> )
 fireEvent.click(screen.getByRole('button',{name:'見本の予約の種類'}))
 fireEvent.click(screen.getByRole('option',{name:'面談'}).querySelector('button')!)
 const opener=screen.getByRole('button',{name:'大きく見る'});opener.focus();fireEvent.click(opener)
 const dialog=await screen.findByRole('dialog',{name:'お客さまの見え方'})
 expect(within(dialog).getByTitle('面談の予約の見本')).toBeTruthy()
 fireEvent.click(within(dialog).getByRole('tab',{name:'予約の履歴'}))
 expect(within(dialog).getByRole('heading',{name:'予約の履歴'})).toBeTruthy()
 fireEvent.click(within(dialog).getByRole('tab',{name:'予約',exact:true}))
 expect(within(dialog).getByTitle('面談の予約の見本')).toBeTruthy()
 fireEvent.click(within(dialog).getByRole('button',{name:'見本の予約の種類'}))
 fireEvent.click(screen.getByRole('option',{name:'イベント'}).querySelector('button')!)
 expect(within(dialog).getByTitle('イベントの予約の見本')).toBeTruthy()
 fireEvent.click(within(dialog).getAllByRole('button',{name:'閉じる',exact:true})[0])
 expect(screen.queryByRole('dialog',{name:'保存していない変更があります'})).toBeNull()
 await waitFor(()=>expect(document.activeElement).toBe(opener))
 expect(screen.getByTitle('イベントの予約の見本')).toBeTruthy()
})

test('右欄には見出しと拡大と説明の口があり、窓内の見本には重ねて出さない',()=>{
 const view=render(<CustomerLookPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店"/>)
 expect(screen.getByRole('heading',{name:'お客さまの見え方'})).toBeTruthy()
 expect(screen.getByRole('button',{name:'大きく見る'})).toBeTruthy()
 fireEvent.click(screen.getByRole('button',{name:'お客さまの見え方の説明'}))
 expect(screen.getByText('操作できる見本です。予約や通知は送られません。')).toBeTruthy()
 view.unmount()
 render(<OverlayDepthContext.Provider value={1}><CustomerLookPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店"/></OverlayDepthContext.Provider>)
 expect(screen.queryByRole('heading',{name:'お客さまの見え方'})).toBeNull()
 expect(screen.queryByRole('button',{name:'大きく見る'})).toBeNull()
 expect(screen.queryByRole('button',{name:'お客さまの見え方の説明'})).toBeNull()
 expect(screen.queryByText('操作できる見本です。予約や通知は送られません。')).toBeNull()
 expect(screen.getByRole('tablist',{name:'見本の画面'})).toBeTruthy()
})

test.each([0,1])('お客さまの見え方は右欄とプレビュー窓で本物の比率を選ぶ（深さ%s）',depth=>{
 const {container}=render(<OverlayDepthContext.Provider value={depth}><CustomerLookPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店"/></OverlayDepthContext.Provider>)
 const mode=()=>container.querySelector('[data-line-preview-part="device-frame"]')?.getAttribute('data-height-mode')
 for(const name of ['予約','回答フォーム','予約の履歴','来店スタンプ']) {
  fireEvent.click(screen.getByRole('tab',{name,exact:true}))
  expect(mode()).toBe('standard')
 }
 })

test('お客さまの見え方と並べても、予約の単独の見本は通常の器を使う',()=>{
 const {container}=render(<><CustomerLookPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店"/><CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店" accountId={null}/></>)
 expect([...container.querySelectorAll('[data-line-preview-part="device-frame"]')].map(el=>el.getAttribute('data-height-mode'))).toEqual(['standard','compact'])
})


test('大きく見るでも表示済みのiframeを再作成せず、閉じてからも同じ見本を使う',async()=>{
 render(<CustomerLookPreview look={DEFAULT_CUSTOMER_LOOK} accountName="見本の店" accountId="a"/>);
 const original=screen.getByTitle('サロンの予約の見本');
 fireEvent.click(screen.getByRole('button',{name:'大きく見る'}));
 const dialog=await screen.findByRole('dialog',{name:'お客さまの見え方'});
 expect(within(dialog).getByTitle('サロンの予約の見本')).toBe(original);
 expect(screen.getAllByTitle('サロンの予約の見本')).toHaveLength(1);
 fireEvent.click(within(dialog).getAllByRole('button',{name:'閉じる',exact:true})[0]);
 await waitFor(()=>expect(screen.getByTitle('サロンの予約の見本')).toBe(original));
})
