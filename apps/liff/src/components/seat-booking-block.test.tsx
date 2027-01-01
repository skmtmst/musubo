// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {type FormInputBlock} from '@line-crm/shared';
import SeatBookingBlock from './seat-booking-block.js';
const fixtures=vi.hoisted(()=>({availability:vi.fn(),courses:vi.fn()}));
vi.mock('../lib/api.js',()=>({restaurantBookingApi:fixtures}));
afterEach(()=>{cleanup();vi.clearAllMocks()});
it.each([true,false])('席のフォームは満席表示=%sの応答を使い、貸切・休業の理由を保つ',async full=>{
 fixtures.courses.mockResolvedValue({success:true,data:[]});
 const slot=(hm:string,unavailableReason?:string)=>({startsAt:`2099-06-01T${hm}:00+09:00`,endsAt:'2099-06-01T20:00:00+09:00',available:!unavailableReason,remainingTables:unavailableReason?0:1,seatTypes:[],...(unavailableReason?{unavailableReason}:{})});
 fixtures.availability.mockResolvedValue({success:true,data:{slots:[slot('13:00'),slot('14:00','private_event'),slot('15:00','temporary_closed'),...(full?[slot('16:00','full')]:[])]}});
 const block={id:'booking',kind:'input',type:'booking',name:'席の予約',label:'席の予約',booking:{kind:'seats',storeId:'store'}} as FormInputBlock;
 render(<SeatBookingBlock block={block} value="" onChange={vi.fn()}/>);
 fireEvent.change(screen.getByRole('spinbutton'), {target:{value:'2'}});
 expect(await screen.findByRole('radio',{name:'14:00 貸切'})).toBeTruthy();
 expect(screen.getByRole('radio',{name:'15:00 休業'})).toBeTruthy();
 expect(!!screen.queryByRole('radio',{name:'16:00 満席'})).toBe(full);
});
