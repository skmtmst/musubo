// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import EventWaitlistOffer from './event-waitlist-offer.js';
import { api } from '../lib/api.js';
import { LiffApiError } from '../lib/api-error.js';
vi.mock('../lib/api.js', () => ({ api: {
  eventWaitlistOffer: vi.fn(), acceptEventWaitlistOffer: vi.fn(),
  customerLook: vi.fn().mockResolvedValue({success:true,data:{settings:{}}}),
  liffConfig: vi.fn().mockResolvedValue({success:true,data:{}}),
} }));
vi.mock('@line/liff', () => ({ default: { closeWindow: vi.fn() } }));
const message='回数券・月謝を用意してからもう一度承諾してください';
const detail={waitlistId:'w',eventId:'e',slotId:'s',eventName:'見本の体験会',venueName:'見本の会場',startsAt:'2099-06-02T01:00:00Z',endsAt:'2099-06-02T03:00:00Z',partySize:1,status:'offered',expiresAt:'2099-06-01T01:00:00Z',remainingSeconds:3600,canAccept:true};
const confirmed={success:true,data:{bookingId:'event-waitlist:w',status:'confirmed',alreadyConfirmed:true}} as const;
beforeEach(()=>{
 vi.mocked(api.eventWaitlistOffer).mockResolvedValue({success:true,data:detail});
 vi.mocked(api.acceptEventWaitlistOffer).mockRejectedValue(new LiffApiError(400,{error:{code:'pass_required',message,requestId:'test',fieldErrors:[]}}));
});
afterEach(()=>{cleanup();vi.useRealTimers();vi.clearAllMocks();});
function Where(){const loc=useLocation();return <p>{loc.pathname+loc.search}</p>;}
function show(){return render(<MemoryRouter initialEntries={['/?eventWaitlistToken=token&liffId=L1&ref=link%2F1']}><Routes><Route path="/" element={<EventWaitlistOffer token="token"/>}/><Route path="/mypage" element={<Where/>}/></Routes></MemoryRouter>);}
async function requirePass(){show();fireEvent.click(await screen.findByRole('button',{name:'この席を取る'}));await screen.findByText(message);}
it('券の案内をエラーにせず期限・再承諾・券確認を表示する',async()=>{
 await requirePass();
 expect(screen.queryByText('送信できませんでした')).toBeNull();
 expect(screen.queryByText('この案内は使えませんでした')).toBeNull();
 expect(screen.getByText('あと 1時間 0分 取っておきます')).toBeTruthy();
 expect(screen.getByRole('button',{name:'もう一度承諾する'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'回数券と月謝を見る'}));
 expect(await screen.findByText('/mypage?liffId=L1&ref=link%2F1')).toBeTruthy();
});
it('券を用意した後は同じ案内を再承諾して成功を表示する',async()=>{
 await requirePass();
 vi.mocked(api.acceptEventWaitlistOffer).mockResolvedValueOnce(confirmed);
 fireEvent.click(screen.getByRole('button',{name:'もう一度承諾する'}));
 expect(await screen.findByText('予約が確定しました')).toBeTruthy();
 expect(api.acceptEventWaitlistOffer).toHaveBeenNthCalledWith(2,'token');
 expect(api.eventWaitlistOffer).toHaveBeenCalledTimes(1);
});
it('同時承諾の2件目の成功も確定として表示する',async()=>{
 vi.mocked(api.acceptEventWaitlistOffer).mockResolvedValueOnce(confirmed);
 show();fireEvent.click(await screen.findByRole('button',{name:'この席を取る'}));
 expect(await screen.findByText('予約が確定しました')).toBeTruthy();
 expect(screen.queryByText('この案内は使えませんでした')).toBeNull();
});
it('券を用意している間も元の期限から時間を減らし、期限後は再承諾しない',async()=>{
 vi.useFakeTimers();vi.mocked(api.eventWaitlistOffer).mockResolvedValue({success:true,data:{...detail,remainingSeconds:5}});
 await act(async()=>{show();});
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'この席を取る'}));});
 expect(screen.getByText(message)).toBeTruthy();
 await act(async()=>{vi.advanceTimersByTime(5000);window.dispatchEvent(new Event('focus'));});
 expect(screen.queryByText(/取っておきます/)).toBeNull();
 const retry=screen.getByRole('button',{name:'もう一度承諾する'}) as HTMLButtonElement;
 expect(retry.disabled).toBe(true);
 fireEvent.click(retry);expect(api.acceptEventWaitlistOffer).toHaveBeenCalledTimes(1);
});

it('券以外の申込不可は利用済み・席の確保不可を表示し、券の追加へ案内しない',async()=>{
 vi.mocked(api.acceptEventWaitlistOffer).mockRejectedValueOnce(new LiffApiError(409,{error:{code:'waitlist_offer_unavailable',message:'この案内は使えません',requestId:'test',fieldErrors:[]}}));
 show();fireEvent.click(await screen.findByRole('button',{name:'この席を取る'}));
 expect(await screen.findByText('この案内はすでに利用済みか、席を確保できませんでした。')).toBeTruthy();
 expect(screen.queryByText(message)).toBeNull();
 expect(screen.queryByRole('button',{name:'回数券と月謝を見る'})).toBeNull();
 expect(screen.queryByText('送信できませんでした')).toBeNull();
});
