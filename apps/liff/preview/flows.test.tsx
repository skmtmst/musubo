// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {BrowserRouter} from 'react-router-dom';
import {DEFAULT_CUSTOMER_LOOK} from '@line-crm/shared';
import Booking from '../src/pages/booking.js';
import SeatReserve from '../src/pages/seat/seat-reserve.js';
import CustomerStyleScope from '../src/components/customer-style-scope.js';
import {setLiffContext} from '../src/lib/liff-auth.js';
import {createPreviewTransport} from './transport.js';
import sdk from './line-sdk.js';
import {PREVIEW_CONFIG,type PreviewKind} from '@line-crm/shared';
function setup(kind:PreviewKind){
 window.history.replaceState(null,'',kind==='restaurant'?'/?token=sample-store':'/');
 setLiffContext({liffId:`sample-${kind}`,lineUserId:'sample-user',idToken:'sample-not-a-token',sdk});
 vi.stubGlobal('fetch',vi.fn(createPreviewTransport({type:PREVIEW_CONFIG,kind,look:DEFAULT_CUSTOMER_LOOK,accountName:'見本の店'})));
}
async function clickButton(name:string){const button=await waitFor(()=>{const current=screen.getByRole('button',{name});expect(current.hasAttribute('disabled')).toBe(false);return current});await act(async()=>{fireEvent.click(button)})}
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
it.each(['salon','consult'] as const)('本物の %s はメニュー→担当→日時→確認→完了まで見本内で進む',async kind=>{
 setup(kind);
 render(<BrowserRouter>{kind==='consult'?<CustomerStyleScope><Booking/></CustomerStyleScope>:<Booking/>}</BrowserRouter>);
 await screen.findByText(kind==='consult'?'面談の種類を選んでください':'予約内容を選んでください');
 const menu=(await screen.findByText(kind==='consult'?'個別相談':'カット')).closest('button')!;await act(async()=>{fireEvent.click(menu)});
 await clickButton('担当を選ぶ');
 fireEvent.click((await screen.findByText(kind==='consult'?'相談担当':'担当スタッフ')).closest('button')!);
 await clickButton('日時を選ぶ');
 fireEvent.click(await screen.findByRole('button',{name:'13:00'}));
 await clickButton('次へ');
 if(kind==='consult')fireEvent.click(await screen.findByLabelText('対面'));
 const submit=await screen.findByRole('button',{name:'この内容で予約を確定する'});
 await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));
 fireEvent.click(submit);
 await screen.findByText('予約が確定しました');
 expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).includes('/requests')&&init?.method==='POST')).toBe(true);
});
it('本物の飲食店は人数・日時→コース→確認へ進み、見本内で確定できる',async()=>{
 setup('restaurant');render(<BrowserRouter><SeatReserve/></BrowserRouter>);
 await screen.findByText('人数を選ぶと、空いている日が出ます');
 fireEvent.click(screen.getByRole('button',{name:'人数を増やす'}));
 fireEvent.click(await screen.findByRole('radio',{name:'18:00 空きあり'}));
 fireEvent.click(screen.getByRole('button',{name:'この時刻で進む'}));
 await screen.findByRole('heading',{name:'コースを選んでください'});
 fireEvent.click(screen.getByRole('button',{name:/季節のコース/}));
 await clickButton('このコースで進む');
 await screen.findByText('ご予約の内容');
 expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).includes('/restaurant/holds')&&init?.method==='POST'&&JSON.parse(String(init.body)).courseId==='sample-course')).toBe(true);
 fireEvent.change(screen.getByPlaceholderText('お店からの連絡用'),{target:{value:'09012345678'}});
 fireEvent.click(screen.getByRole('button',{name:'予約を確定する'}));
 await screen.findByText('ご予約を受け付けました');
});
