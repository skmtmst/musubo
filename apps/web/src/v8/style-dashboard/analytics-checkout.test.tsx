// @vitest-environment happy-dom
import React from 'react'
import {cleanup,render,screen,within} from '@testing-library/react'
import {afterEach,expect,it} from 'vitest'
import {checkoutAnalytics} from './analytics-checkout'
import {StyleAnalyticsView} from './analytics'
afterEach(cleanup)
it('税込の会計だけを売上にし、未入力の組数と1組あたりの平均の分母を出す',()=>{
 const data=checkoutAnalytics({current:{total:8600,average:4300,groups:3,enteredGroups:2,missingGroups:1},previous:{total:8000,average:8000,groups:1,enteredGroups:1,missingGroups:0},daily:[{date:'2026-12-08',total:8600}]},[{id:'checkout',label:'お会計'}])
 render(<StyleAnalyticsView data={data} error={false} onTab={()=>{}} onRetry={()=>{}} onRowOpen={()=>{}}/> )
 expect(within(screen.getByLabelText('売上（お会計の合計）')).getByText('¥8,600')).toBeTruthy()
 expect(within(screen.getByLabelText('1組あたりの平均')).getByText('¥4,300')).toBeTruthy()
 expect(screen.getByText('来店 3組のうち 2組で計算')).toBeTruthy();expect(screen.getByText('入れていない来店 1組')).toBeTruthy()
 expect(screen.getByRole('img',{name:'日ごとの売上のグラフ'})).toBeTruthy()
 expect(screen.queryByRole('complementary',{name:'内訳'})).toBeNull()
 expect(screen.queryByText(/期間内の支払い明細/)).toBeNull()
})
it('入力済みの0円と未入力を区別する',()=>{
 const summary={total:0,average:0,groups:1,enteredGroups:1,missingGroups:0}
 expect(checkoutAnalytics({current:summary,previous:summary,daily:[]},[]).cards[0].valueText).toBe('¥0')
 expect(checkoutAnalytics(undefined,[]).cards[0].valueText).toBe('—')
})
