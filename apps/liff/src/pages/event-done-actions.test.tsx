// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { CustomerStyleContext } from '../components/customer-style-scope.js';
import EventDone from './event-done.js';
import type { EventBookingMine } from '../lib/api.js';
const calls=vi.hoisted(()=>({get:vi.fn(async()=>({name:'教室'})),wait:vi.fn(),bookings:vi.fn(async(): Promise<{ items: Partial<EventBookingMine>[] }> => ({items:[]})),cancel:vi.fn(async()=>({ok:true}))}));
vi.mock('../lib/api.js',()=>({api:{getEvent:calls.get,myEventBookings:calls.bookings,myEventWaitlist:calls.wait,cancelMyEventWaitlist:calls.cancel}}));
vi.mock('@line/liff',()=>({default:{closeWindow:vi.fn()}}));
vi.mock('../components/liff-look-scope.js',()=>({default:({children}:{children:React.ReactNode})=>children}));
vi.mock('../components/ui/liff-header.js',()=>({default:()=>null}));
afterEach(()=>{cleanup();vi.clearAllMocks()});
function show(status:string){
  render(<CustomerStyleContext.Provider value="lesson"><MemoryRouter initialEntries={[`/events/event/done?status=${status}&waitSlot=slot`]}><Routes>
    <Route path="/events/:id/done" element={<EventDone/>}/><Route path="/events/me" element={<p>履歴へ移動</p>}/>
  </Routes></MemoryRouter></CustomerStyleContext.Provider>);
}
test.each(['confirmed','requested'])('確定と承認待ち%sは履歴へ進み、業種の連絡先を案内する',async status=>{
  calls.wait.mockResolvedValue({items:[]});show(status);
  if(status==='requested')expect(screen.getByText(/教室の確認をお待ちください/)).toBeTruthy();
  expect(screen.getByRole('button',{name:'LINEに戻る'})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'キャンセル待ちを取り消す'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'自分のクラスを見る'}));
  await screen.findByText('履歴へ移動');expect(calls.cancel).not.toHaveBeenCalled();
});
test('自分の待ちがある場合だけ取り消しを出し、確認してから同じIDを送る',async()=>{
  calls.wait.mockResolvedValue({items:[{id:'wait',event_id:'event',slot_id:'slot',status:'waiting',queue_position:2}]});show('waitlisted');
  fireEvent.click(await screen.findByRole('button',{name:'キャンセル待ちを取り消す'}));
  expect(screen.queryByRole('button',{name:'自分のクラスを見る'})).toBeNull();
  expect(calls.cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'取り消す'}));
  await screen.findByText('履歴へ移動');expect(calls.cancel).toHaveBeenCalledExactlyOnceWith('wait');
});
test.each(['', 'unexpected'])('不明な申し込み状態 %s を確定と表示しない', async status => {
  show(status);
  expect(screen.getByText('申し込みの状態を確認してください')).toBeTruthy();
  expect(screen.queryByText('申し込みが確定しました')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '自分のクラスを見る' }));
  expect(await screen.findByText('履歴へ移動')).toBeTruthy();
});

test.each(['confirmed', 'requested', 'waitlisted'])('完了状態 %s の日時を日付付きで示す', async status => {
  calls.wait.mockResolvedValue({ items: [] })
  render(<CustomerStyleContext.Provider value="lesson"><MemoryRouter initialEntries={[`/events/event/done?status=${status}&startsAt=2099-10-20T01%3A00%3A00Z`]}><Routes>
    <Route path="/events/:id/done" element={<EventDone />} />
  </Routes></MemoryRouter></CustomerStyleContext.Provider>)
  await screen.findByText(/教室/, { selector: 'dd' })
  expect(screen.getByText('日時', { exact: true }).parentElement?.textContent).toContain('10月20日')
  expect(screen.getByText('日時', { exact: true }).parentElement?.textContent).toContain('10:00')
})

test('終了時刻も確認でき、日またぎの終わりは日付ごと改行する', async () => {
  render(<MemoryRouter initialEntries={['/events/event/done?status=requested&startsAt=2099-10-20T13%3A00%3A00Z&endsAt=2099-10-20T16%3A00%3A00Z']}><Routes>
    <Route path="/events/:id/done" element={<EventDone />} />
  </Routes></MemoryRouter>)
  const row = await screen.findByText(/10月21日/, { selector: 'dd' })
  expect(row.textContent).toContain('22:00\n〜 10月21日')
  expect(row.textContent).toContain('01:00')
})

test('日時クエリが壊れていても落ちず、自分の待ちにある日付と順番を出す', async () => {
  calls.wait.mockResolvedValueOnce({ items: [{ id: 'wait', event_id: 'event', slot_id: 'slot', status: 'waiting', queue_position: 2, slot_starts_at: '2099-10-20T01:00:00Z' }] })
  render(<MemoryRouter initialEntries={['/events/event/done?status=waitlisted&waitSlot=slot&startsAt=invalid&endsAt=invalid']}><Routes>
    <Route path="/events/:id/done" element={<EventDone />} />
  </Routes></MemoryRouter>)
  expect(await screen.findByText(/10月20日/, { selector: 'dd' })).toBeTruthy()
  expect(screen.getByText('2 番目')).toBeTruthy()
  expect(document.body.textContent).not.toContain('Invalid Date')
})

function showBooking(query = '') {
  return render(<MemoryRouter initialEntries={[`/events/event/done?status=requested&bookingId=booking${query}`]}><Routes>
    <Route path="/events/:id/done" element={<EventDone />} />
  </Routes></MemoryRouter>);
}

test('日時のない承認待ちURLは、自分の指定予約から開始と終了を復元する', async () => {
  calls.bookings.mockResolvedValueOnce({ items: [
    { id: 'another', event_id: 'event', slot_starts_at: '2099-10-21T01:00:00Z', slot_ends_at: '2099-10-21T02:00:00Z' },
    { id: 'booking', event_id: 'event', slot_starts_at: '2099-10-20T01:00:00Z', slot_ends_at: '2099-10-20T02:00:00Z' },
  ] });
  showBooking();
  const row = await screen.findByText(/10月20日/, { selector: 'dd' });
  expect(row.textContent).toContain('10:00');
  expect(row.textContent).toContain('11:00');
  expect(row.textContent).not.toContain('10月21日');
  expect(calls.bookings).toHaveBeenCalledWith('upcoming');
});

test('別イベントの同じIDを日時の代わりに使わず、再試行で日時を取り直す', async () => {
  calls.bookings.mockResolvedValueOnce({ items: [
    { id: 'booking', event_id: 'other', slot_starts_at: '2099-10-21T01:00:00Z', slot_ends_at: '2099-10-21T02:00:00Z' },
  ] });
  calls.bookings.mockResolvedValueOnce({ items: [{ id: 'booking', event_id: 'event', slot_starts_at: '2099-10-20T01:00:00Z', slot_ends_at: '2099-10-20T02:00:00Z' }] });
  showBooking();
  fireEvent.click(await screen.findByRole('button', { name: '日時を読み直す' }));
  await screen.findByText(/10月20日/, { selector: 'dd' });
  expect(calls.bookings).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/10月21日/, { selector: 'dd' })).toBeNull();
});

const restoredBooking = { id: 'booking', event_id: 'event', slot_starts_at: '2099-10-20T01:00:00Z', slot_ends_at: '2099-10-20T02:00:00Z' };

test.each(['', 'unexpected', 'waitlisted'])('対象外の状態 %s では、取得せず確認中に止まらない', async status => {
  calls.wait.mockResolvedValue({ items: [] });
  render(<CustomerStyleContext.Provider value="lesson"><MemoryRouter initialEntries={[`/events/event/done?status=${status}&bookingId=booking`]}><Routes>
    <Route path="/events/:id/done" element={<EventDone />} />
  </Routes></MemoryRouter></CustomerStyleContext.Provider>);
  expect(await screen.findByText('自分のクラスで日時を確認してください')).toBeTruthy();
  expect(screen.queryByText('日時を確認しています…')).toBeNull();
  expect(calls.bookings).not.toHaveBeenCalled();
});

test.each(['&startsAt=2099-12-31T01:00:00Z', '&endsAt=2099-12-31T02:00:00Z', '&startsAt=2099-12-31T02:00:00Z&endsAt=2099-12-31T01:00:00Z'])('不完全な日時 %s は同じ予約の開始と終了で復元する', async query => {
  calls.bookings.mockResolvedValueOnce({ items: [restoredBooking] });
  showBooking(query);
  const row = await screen.findByText(/10月20日/, { selector: 'dd' });
  expect(row.textContent).toContain('11:00');
  expect(row.textContent).not.toContain('12月31日');
});

test('イベント名と日時の同時失敗でも案内を残し、日時を読み直して回復する', async () => {
  calls.get.mockRejectedValueOnce(new Error('offline'));
  calls.bookings.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [restoredBooking] });
  showBooking();
  const retry = await screen.findByRole('button', { name: '日時を読み直す' });
  expect(screen.getByText('自分のイベントで日時を確認してください')).toBeTruthy();
  fireEvent.click(retry);
  expect(await screen.findByText(/10月20日/, { selector: 'dd' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '日時を読み直す' })).toBeNull();
});

test.each([{ ...restoredBooking, source: 'waitlist' as const }, { ...restoredBooking, slot_starts_at: 'invalid' }])('予約でない・日時不正の行を代わりに表示しない', async item => {
  calls.bookings.mockResolvedValueOnce({ items: [item] });
  showBooking();
  expect(await screen.findByRole('button', { name: '日時を読み直す' })).toBeTruthy();
  expect(screen.queryByText(/10月20日/, { selector: 'dd' })).toBeNull();
  expect(document.body.textContent).not.toContain('Invalid Date');
});

test('日時付きの通常URLでは追加取得せず、日時なし確定URLでは本文も復元する', async () => {
  const view = render(<MemoryRouter initialEntries={['/events/event/done?status=confirmed&bookingId=booking&startsAt=2099-10-20T01:00:00Z&endsAt=2099-10-20T02:00:00Z']}><Routes><Route path="/events/:id/done" element={<EventDone />} /></Routes></MemoryRouter>);
  await screen.findByText(/10月20日/, { selector: 'dd' });
  expect(calls.bookings).not.toHaveBeenCalled();
  view.unmount();
  calls.bookings.mockResolvedValueOnce({ items: [restoredBooking] });
  render(<MemoryRouter initialEntries={['/events/event/done?status=confirmed&bookingId=booking']}><Routes><Route path="/events/:id/done" element={<EventDone />} /></Routes></MemoryRouter>);
  expect(await screen.findByText(/10:00にお待ちしています/)).toBeTruthy();
});

function NavigateToBooking() {
  const navigate = useNavigate();
  return <button onClick={() => navigate('/events/next/done?status=requested&bookingId=next')}>次の受付</button>;
}

test('画面切替後に古い日時取得が返っても、新しい受付へ混ぜない', async () => {
  let resolveOld!: (value: { items: Partial<EventBookingMine>[] }) => void;
  calls.bookings.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; })).mockResolvedValueOnce({ items: [{ ...restoredBooking, id: 'next', event_id: 'next', slot_starts_at: '2099-10-21T01:00:00Z', slot_ends_at: '2099-10-21T02:00:00Z' }] });
  render(<MemoryRouter initialEntries={['/events/event/done?status=requested&bookingId=booking']}><NavigateToBooking /><Routes><Route path="/events/:id/done" element={<EventDone />} /></Routes></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '次の受付' }));
  await screen.findByText(/10月21日/, { selector: 'dd' });
  resolveOld({ items: [restoredBooking] });
  await Promise.resolve();
  expect(screen.queryByText(/10月20日/, { selector: 'dd' })).toBeNull();
});
