// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true}}
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {DEFAULT_CUSTOMER_LOOK} from '@line-crm/shared'
import CustomerLookPreview from './customer-look-preview'
vi.mock('@/hooks/use-account-style',()=>({useAccountStyle:()=>({data:null})}))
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
