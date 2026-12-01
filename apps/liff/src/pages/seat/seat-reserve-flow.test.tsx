// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { defaultRestaurantReservationForm,type RestaurantCustomerBooking,type RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 席の予約の動き。
 * - ① で時刻を選ぶと仮押さえ (店・時刻・人数・受付番号) → ② で返った版を指定して確定 → ③
 * - 届いたか分からない失敗の再試行は同じ受付番号、断られたら新しい番号
 * - 仮押さえの期限切れは確定できない
 * - リンクが無いときは案内を出す
 */

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 143' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => ({
  api: { customerLook: vi.fn().mockResolvedValue({success:true,data:{settings:{liff_theme:"line"}}}),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountName: '然 - NEN -' } }),
    bookingSettings: vi.fn().mockResolvedValue({}),
    seatWaitlists: vi.fn().mockResolvedValue({ waitlist: [] }),
    registerSeatWaitlist: vi.fn().mockResolvedValue({ id: "waiting-seat" }),
    cancelSeatWaitlist: vi.fn().mockResolvedValue({ status: "cancelled" }),
  },
  restaurantBookingApi: {
    link: vi.fn(),
    menu: vi.fn(),
    courses: vi.fn().mockResolvedValue({success:true,data:[]}),
    referrals: vi.fn().mockResolvedValue({success:true,data:[]}),
    referral: vi.fn(),
    availability: vi.fn(),
    hold: vi.fn(),
    mine: vi.fn(),
    confirm: vi.fn(),
    cancel: vi.fn(),
    reschedule: vi.fn(),
  },
}));
vi.mock('../../lib/user-message.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});

const { restaurantBookingApi: seat, api } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');

function slots(date: string): RestaurantCustomerSlot[] {
  return ['18:00', '19:00', '19:30'].map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    return {
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(),
      available: hm !== '19:30',
      remainingTables: hm === '19:30' ? 0 : 3,
      seatTypes: ['table'],
    };
  });
}
function held(over: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'r1',
    storeId: 'st',
    startsAt: new Date('2026-10-07T19:00:00+09:00').toISOString(),
    endsAt: new Date('2026-10-07T21:00:00+09:00').toISOString(),
    guestCount: 2,
    status: 'pending',
    version: 3,
    holdExpiresAt: new Date(Date.now() + 600000).toISOString(),
    note: null,
    customerPhone: null,
    seatType: 'table',
    ...over,
  };
}
function err(status: number, error: string) {
  return Object.assign(new Error(`API ${status}`), { status, body: { success: false, error } });
}

function open(entry = '/restaurant/reserve/tok') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<SeatReserve />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '然 - NEN - 本店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.availability).mockImplementation(async (_s, date, guestCount) => ({
    success: true,
    data: { storeId: 'st', date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('席の予約の流れ', () => {
  it('メニューを開いて戻ると人数・時刻・コースがそのまま残る', async () => {
    vi.mocked(seat.menu).mockResolvedValue({
      storeId: 'st', storeName: '見本店', items: [], bookingUrl: 'https://liff.line.me/demo/?page=restaurant&token=tok',
    });
    vi.mocked(seat.courses).mockResolvedValueOnce({
      success: true, data: [{ id: 'course', name: '季節のコース', price: 8800, durationMinutes: 120, allergens: [] }],
    });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '3名' }));
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: /季節のコース/ }));
    fireEvent.click(screen.getByRole('button', { name: /日時を選び直す/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'メニューを見る' }));
    expect(await screen.findByText('メニューは準備中です')).toBeTruthy();
    expect(seat.menu).toHaveBeenCalledWith({ storeId: 'st' });
    expect(screen.queryByRole('link', { name: '席を予約する' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '予約に戻る' }));
    expect(screen.getByRole('radio', { name: '3名' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: '19:00 空きあり' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'メニューを見る' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    expect((await screen.findByRole('button', { name: /季節のコース/ })).getAttribute('aria-pressed')).toBe('true');
  });

  it('時刻を選ぶと仮押さえし、返った版で確定して受け付けましたへ進む', async () => {
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
    vi.mocked(seat.confirm).mockResolvedValue({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null }) });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    expect(screen.getByRole('radio', { name: '19:30 満席' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
    await screen.findByText('内容を確かめてください');
    expect(screen.getByText('席のみ')).toBeTruthy();
    const body = vi.mocked(seat.hold).mock.calls[0]![0];
    expect(body).toMatchObject({ storeId: 'st', startsAt: new Date('2026-10-07T19:00:00+09:00').toISOString(), guestCount: 2 });
    expect(body.requestId).toMatch(/^[a-zA-Z0-9_-]{8,128}$/);
    expect(screen.getByRole('textbox',{name:/お名前/})).toHaveProperty('value','見本 143');
    expect(screen.getByRole('timer').textContent).toContain('10分 お取りしています');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(seat.confirm).toHaveBeenCalledWith('r1', 3, { note: null, customerPhone: null,customerName:'見本 143',allergyNote:null,expectedFormVersion:0 });
    expect(screen.getByText('確定')).toBeTruthy();
    expect(screen.getByText('2名')).toBeTruthy();
    expect(screen.getByText('然 - NEN - 本店')).toBeTruthy();
    expect(screen.queryByText('お席')).toBeNull();
    expect(screen.queryByText('コース')).toBeNull();
  });

  it('ご要望と電話（任意）を入れて確定の口へ送る。お席・遅れたときの決まり・休みの理由を出す', async () => {
    vi.mocked(seat.availability).mockImplementation(async (_s, date, guestCount) => ({
      success: true,
      data: date === '2026-10-09'
        ? { storeId: 'st', date, guestCount, slots: [], unavailableReason: 'temporary_closed' as const, cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 }
        : { storeId: 'st', date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60,
          lateArrivalPolicy: { cancelAfterMinutes: 15, message: '15分を過ぎてご連絡がない場合は、取り消しになることがあります' } },
    }));
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
    vi.mocked(seat.confirm).mockResolvedValue({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null, note: '記念日です', courseName: '記念日のコース' }) });
    open();
    expect(await screen.findByText('10/9（金）は臨時休業のため選べません')).toBeTruthy();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
    await screen.findByText('内容を確かめてください');
    expect(screen.getByText('テーブル席（お店で決めます）')).toBeTruthy();
    expect(screen.getByText('・15分を過ぎてご連絡がない場合は、取り消しになることがあります')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/ご要望/), { target: { value: '記念日です' } });
    fireEvent.change(screen.getByLabelText('電話番号'), { target: { value: '090ー0000ー2222' } });
    expect(screen.getAllByText('任意')).toHaveLength(3);
    expect(screen.queryByText('ご要望（任意）')).toBeNull();
    expect(screen.getByText('5/200文字')).toBeTruthy();
    expect(screen.getByText('13/50文字')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(seat.confirm).toHaveBeenCalledWith('r1', 3, { note: '記念日です', customerPhone: '09000002222',customerName:'見本 143',allergyNote:null,expectedFormVersion:0 });
    expect(screen.getByText('記念日のコース')).toBeTruthy();
    expect(screen.queryByText('お席')).toBeNull();
  });

  it('電話の形が違うときは送らずに理由を出す', async () => {
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
    await screen.findByText('内容を確かめてください');
    fireEvent.change(screen.getByLabelText('電話番号'), { target: { value: 'でんわ' } });
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    expect(await screen.findByText('電話番号は0から始まる10〜11桁の数字で入れてください。')).toBeTruthy();
    expect(seat.confirm).not.toHaveBeenCalled();
  });

  it('届いたか分からない失敗の再試行は同じ受付番号、断られたら新しい番号', async () => {
    vi.mocked(seat.hold)
      .mockRejectedValueOnce(err(500, 'booking_failed'))
      .mockRejectedValueOnce(err(409, 'slot_conflict'));
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
    await screen.findByText(/送信できませんでした/);
    fireEvent.click(screen.getByRole('button', { name: 'コースを選んで進む' }));
    await screen.findByText(/ほかの方の予約で埋まりました/);
    const ids = vi.mocked(seat.hold).mock.calls.map((c) => c[0].requestId);
    expect(ids[0]).toBe(ids[1]);
    vi.mocked(seat.hold).mockResolvedValueOnce({ success: true, data: held() });
    fireEvent.click(await screen.findByRole('radio', { name: '18:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
    await screen.findByText('内容を確かめてください');
    expect(vi.mocked(seat.hold).mock.calls[2]![0].requestId).not.toBe(ids[1]);
  });

  it('仮押さえが切れたら確定のボタンを押せない', async () => {
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
    vi.mocked(seat.confirm).mockRejectedValue(err(409, 'hold_expired'));
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
    fireEvent.click(await screen.findByRole('button', { name: '予約を確定する' }));
    await screen.findAllByText(/お取りしていた時間が過ぎました/);
    expect(screen.getByRole('button', { name: '予約を確定する' })).toHaveProperty('disabled', true);
  });

  it('予約のリンクが無いときは案内を出す', async () => {
    vi.mocked(seat.link).mockRejectedValue(err(404, 'not_found'));
    open();
    await screen.findByText('予約のページが見つかりません');
  });

  it('仮押さえの送信中に時刻を押しても選び直さず、確認は仮押さえした時刻で出す（監査 L6）', async () => {
    let resolveHold: (v: { success: true; data: RestaurantCustomerBooking }) => void = () => {};
    vi.mocked(seat.hold).mockImplementation(() => new Promise((r) => { resolveHold = r; }));
    vi.mocked(seat.confirm).mockResolvedValue({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null }) });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
    await screen.findByRole('button', { name: 'お取りしています…' });
    // 送信中は日時に戻れず、コースも変更できない。
    expect(screen.getByRole('button', { name: /日時を選び直す/ })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: /席のみ/ })).toHaveProperty('disabled', true);
    resolveHold({ success: true, data: held() });
    await screen.findByText('内容を確かめてください');
    expect(screen.queryByText(/18:00/)).toBeNull();
    expect(screen.getAllByText(/19:00/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(seat.confirm).toHaveBeenCalledWith('r1', 3, { note: null, customerPhone: null,customerName:'見本 143',allergyNote:null,expectedFormVersion:0 });
  });
});

it('XL-01: 席予約の確定中に戻ると古い成功で完了画面へ進まない', async () => {
  vi.mocked(seat.hold).mockResolvedValue({success:true,data:held()});
  let resolve!: (value: {success:true;data:RestaurantCustomerBooking})=>void;
  const pending=new Promise<{success:true;data:RestaurantCustomerBooking}>(r=>{resolve=r;});
  vi.mocked(seat.confirm).mockReturnValue(pending);
  vi.mocked(seat.cancel).mockResolvedValue({success:true,data:held({status:'cancelled'})});
  open();
  fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));
  fireEvent.click(screen.getByRole('button',{name:'この時刻で進む'}));fireEvent.click(await screen.findByRole('button',{name:'コースを選んで進む'}));
  await screen.findByText('内容を確かめてください');
  fireEvent.click(screen.getByRole('button',{name:'予約を確定する'}));
  fireEvent.click(screen.getByRole('button',{name:/時刻を選び直す/}));
  await screen.findByRole('radio',{name:'19:00 空きあり'});
  await act(async()=>{resolve({success:true,data:held({status:'confirmed',holdExpiresAt:null,version:4})});await pending;});
  expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
  expect(screen.getByRole('button',{name:'この時刻で進む'})).toBeTruthy();
});

// 現役 worker の restaurant/main も同じ SeatReserve を読む。
it('E3: 満席の時刻から人数・店を保って待ちに入り、取り消せる', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: '19:30 空いたら知らせる' }));
  fireEvent.click(await screen.findByRole('button', { name: '空いたら知らせる' }));
  await screen.findByText('登録しました。空いたらLINEで知らせます。');
  expect(api.registerSeatWaitlist).toHaveBeenCalledWith({ store_id: 'st', guest_count: 2, starts_at: '2026-10-07T10:30:00.000Z' });
  fireEvent.click(screen.getByRole('button', { name: '取り消す' }));
  await screen.findByText('取り消しました。');
  expect(api.cancelSeatWaitlist).toHaveBeenCalledWith('waiting-seat');
});
it('E3: 休業・貸切・開始1時間前の時刻には席の待ちの入口を出さない', async () => {
  vi.mocked(seat.availability).mockImplementation(async (_s, date, guestCount) => ({ success: true, data: { storeId: 'st', date, guestCount, slots: [
    { ...slots(date)[2]!, unavailableReason: 'private_event' },
    { ...slots(date)[2]!, startsAt: '2026-10-07T00:30:00Z' },
  ], cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } }));
  open(); await screen.findByRole('radio', { name: '19:30 貸切' });
  expect(screen.queryByRole('button', { name: /空いたら知らせる/ })).toBeNull();
});
it('押せない「次へ」には理由の1行を出し、時刻を選んだら消す', async () => {
  open();
  await screen.findByRole('radio', { name: '19:00 空きあり' });
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', true);
  expect(screen.getByText('時刻を選んでください')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '19:00 空きあり' }));
  await screen.findByRole('radio', { name: '19:00 空きあり' });
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', false);
  expect(screen.queryByText('時刻を選んでください')).toBeNull();
});
it('空きが無い日は「ほかの日を選んでください」の1行を出す', async () => {
  vi.mocked(seat.availability).mockImplementation(async (_s, date, guestCount) => ({
    success: true, data: { storeId: 'st', date, guestCount, slots: slots(date).map((s) => ({ ...s, available: false, remainingTables: 0 })), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
  }));
  open();
  await screen.findByRole('radio', { name: '19:00 満席' });
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', true);
  expect(screen.getByText('空いている時刻がありません。ほかの日を選んでください')).toBeTruthy();
});

it('店の必須項目と完了文を使い、入力した名前とアレルギーを同じフォームの版で確定する',async()=>{
 const definition=defaultRestaurantReservationForm();definition.title='お席の受付';definition.completionMessage='ご来店をお待ちしています';
 definition.fields=definition.fields.map(field=>field.id==='allergy'?{...field,label:'食べられない物',required:true}:field.id==='phone'?{...field,enabled:false}:field);
 vi.mocked(seat.link).mockResolvedValue({success:true,data:{id:'st',name:'食堂',timezone:'Asia/Tokyo',reservationForm:{version:8,definition}}});
 vi.mocked(seat.hold).mockResolvedValue({success:true,data:held()});vi.mocked(seat.confirm).mockResolvedValue({success:true,data:held({status:'confirmed',version:4})});
 open();fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));fireEvent.click(screen.getByRole('button',{name:'この時刻で進む'}));fireEvent.click(await screen.findByRole('button',{name:'コースを選んで進む'}));await screen.findByText('内容を確かめてください');
 expect(screen.queryByLabelText(/電話番号/)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'予約を確定する'}));expect(await screen.findByText('食べられない物を入れてください')).toBeTruthy();expect(seat.confirm).not.toHaveBeenCalled();
 fireEvent.change(screen.getByRole('textbox',{name:/お名前/}),{target:{value:'予約する方'}});fireEvent.change(screen.getByRole('textbox',{name:/食べられない物/}),{target:{value:'乳製品'}});
 fireEvent.click(screen.getByRole('button',{name:'予約を確定する'}));await screen.findByText('ご来店をお待ちしています');
 expect(seat.confirm).toHaveBeenCalledWith('r1',3,expect.objectContaining({expectedFormVersion:8,customerName:'予約する方',allergyNote:'乳製品'}));
});
it('フォームが途中で変わったら読み直し、仮押さえと入力を保って新しい版でやり直す',async()=>{
 const definition=defaultRestaurantReservationForm();
 vi.mocked(seat.link).mockResolvedValue({success:true,data:{id:'st',name:'食堂',timezone:'Asia/Tokyo',reservationForm:{version:1,definition}}});
 vi.mocked(seat.hold).mockResolvedValue({success:true,data:held()});
 vi.mocked(seat.confirm).mockRejectedValueOnce(err(409,'reservation_form_changed')).mockResolvedValue({success:true,data:held({status:'confirmed',version:4})});
 open();fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));fireEvent.click(screen.getByRole('button',{name:'この時刻で進む'}));fireEvent.click(await screen.findByRole('button',{name:'コースを選んで進む'}));await screen.findByText('内容を確かめてください');
 fireEvent.change(screen.getByRole('textbox',{name:/お名前/}),{target:{value:'予約する方'}});
 vi.mocked(seat.link).mockResolvedValue({success:true,data:{id:'st',name:'食堂',timezone:'Asia/Tokyo',reservationForm:{version:2,definition}}});
 fireEvent.click(screen.getByRole('button',{name:'予約を確定する'}));await screen.findByText('予約フォームが更新されました。項目を確認して、もう一度予約してください');
 expect(screen.getByRole('textbox',{name:/お名前/})).toHaveProperty('value','予約する方');expect(seat.hold).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole('button',{name:'予約を確定する'}));await screen.findByText('ご予約を受け付けました');
 expect(vi.mocked(seat.confirm).mock.calls[1]).toEqual(['r1',3,expect.objectContaining({expectedFormVersion:2,customerName:'予約する方'})]);
});


it.each([
  { id: 'store-main', name: '然 - NEN - 本店', referralId: null },
  { id: 'store-east', name: '然 - NEN - 東口店', referralId: 'mock-referral' },
])('リンクの対象店 $name を確認カードに残し、同じ仮押さえを確定する', async store => {
  const definition = defaultRestaurantReservationForm();
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: store.id, name: store.name, timezone: 'Asia/Tokyo', reservationForm: { version: 7, definition } } });
  vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held({ storeId: store.id }) });
  vi.mocked(seat.confirm).mockResolvedValue({ success: true, data: held({ storeId: store.id, status: 'confirmed', version: 4, holdExpiresAt: null }) });
  open(`/restaurant/reserve/tok${store.referralId ? `?referralId=${store.referralId}` : ''}`);
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
  const heading = await screen.findByRole('heading', { name: '内容を確かめてください' });
  const summary = heading.parentElement!.querySelector('[data-liff-card]')!;
  expect(summary.textContent).toContain(store.name);
  fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
  await screen.findByText('ご予約を受け付けました');
  expect(seat.confirm).toHaveBeenCalledWith('r1', 3, { note: null, customerPhone: null, customerName: '見本 143', allergyNote: null, expectedFormVersion: 7, ...(store.referralId ? { referralId: store.referralId } : {}) });
});

it('変更予約もリンクの店名を折り畳み外に出し、仮押さえなしで同じ予約と版を送る', async () => {
  const original = held({ id: 'booking-east', storeId: 'store-east', startsAt: '2026-10-08T10:00:00.000Z', endsAt: '2026-10-08T12:00:00.000Z', status: 'confirmed', version: 9, holdExpiresAt: null });
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'store-east', name: '然 - NEN - 東口店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [original] });
  vi.mocked(seat.reschedule).mockResolvedValue({ success: true, data: { ...original, version: 10 } });
  open('/restaurant/reserve/tok?view=mine');
  fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変える' }));
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'コースを選んで進む' }));
  const heading = await screen.findByRole('heading', { name: '内容を確かめてください' });
  expect(heading.parentElement!.querySelector('[data-liff-card]')?.textContent).toContain('然 - NEN - 東口店');
  expect(seat.hold).not.toHaveBeenCalled();
  expect(seat.confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'この内容に変える' }));
  await screen.findByText('ご予約を変更しました');
  expect(seat.reschedule).toHaveBeenCalledWith('booking-east', { expectedVersion: 9, startsAt: '2026-10-08T10:00:00.000Z', guestCount: 2, courseId: null });
});

it('日時のあと写真付きコースを選び、選択後の空きを確認して仮押さえする', async () => {
  vi.mocked(seat.courses).mockResolvedValue({success:true,data:[{id:'c1',name:'見本コース',durationMinutes:90,price:3000,allergens:[],photoUrl:'https://example.test/course.png'}]});
  vi.mocked(seat.hold).mockResolvedValue({success:true,data:held({courseId:'c1',courseName:'見本コース'})});
  open();
  fireEvent.click(await screen.findByRole('radio', {name:'19:00 空きあり'}));
  fireEvent.click(screen.getByRole('button', {name:'この時刻で進む'}));
  expect(seat.hold).not.toHaveBeenCalled();
  const course=screen.getByRole('button',{name:/見本コース/});
  expect(course.querySelector('img')?.getAttribute('src')).toBe('https://example.test/course.png');
  fireEvent.click(course);
  await waitFor(() => expect(screen.getByRole('button',{name:'コースを選んで進む'})).toHaveProperty('disabled',false));
  fireEvent.click(screen.getByRole('button',{name:'コースを選んで進む'}));
  await screen.findByText('内容を確かめてください');
  expect(seat.hold).toHaveBeenCalledWith(expect.objectContaining({courseId:'c1'}));
});

it('コースを選んだ後に時刻が満席なら仮押さえせず日時を選び直す', async () => {
  vi.mocked(seat.courses).mockResolvedValue({success:true,data:[{id:'c1',name:'見本コース',durationMinutes:90,price:3000,allergens:[],photoUrl:null}]});
  vi.mocked(seat.availability).mockImplementation(async (_s,date,guestCount,courseId) => ({success:true,data:{storeId:'st',date,guestCount,slots:slots(date).map(x => courseId ? {...x,available:false,remainingTables:0} : x),cancelDeadlineMinutesBefore:120,cutoffMinutesBefore:60}}));
  open();
  fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));
  fireEvent.click(screen.getByRole('button',{name:'この時刻で進む'}));
  fireEvent.click(screen.getByRole('button',{name:/見本コース/}));
  expect(await screen.findByText(/このコースでは選んだ時刻を利用できません/)).toBeTruthy();
  expect(screen.getByRole('button',{name:'コースを選んで進む'})).toHaveProperty('disabled',true);
  expect(seat.hold).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/日時を選び直す/}));
  expect(screen.getByRole('radiogroup',{name:'人数'})).toBeTruthy();
});

it('人数と日付の札を選び、休みの札は選べない', async () => {
  vi.mocked(seat.availability).mockImplementation(async (_s, date, guestCount) => ({success:true,data:{storeId:'st',date,guestCount,slots:date === '2026-10-09' ? [] : slots(date),unavailableReason:date === '2026-10-09' ? 'temporary_closed' : undefined,cancelDeadlineMinutesBefore:120,cutoffMinutesBefore:60}}));
  open();
  fireEvent.click(await screen.findByRole('radio', {name:'5名以上'}));
  fireEvent.change(screen.getByRole('combobox',{name:'5名以上の人数'}),{target:{value:'7'}});
  await waitFor(() => expect(seat.availability).toHaveBeenCalledWith('st',expect.any(String),7,null));
  expect(await screen.findByText('10/9（金）は臨時休業のため選べません')).toBeTruthy();
  expect(screen.getByRole('button',{name:/10月9日 お休み/})).toHaveProperty('disabled',true);
});

it('週とカレンダーを切り替え、日付の空きを読んで選べる', async () => {
  open();
  expect(await screen.findByRole('heading',{name:'人数と日時を選んでください'})).toBeTruthy();
  expect(screen.getByRole('radio',{name:'週で見る'}).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('radio',{name:'カレンダー'}));
  const day=await screen.findByRole('button',{name:'10月8日 空きあり'});
  fireEvent.click(day);
  expect(screen.getByRole('radio',{name:'週で見る'}).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));
  fireEvent.click(screen.getByRole('button',{name:'この時刻で進む'}));
  expect(screen.getByRole('button',{name:/席のみ/}).querySelector('img')).toBeNull();
  expect(screen.getByRole('button',{name:/席のみ/}).querySelector('[aria-hidden="true"]')?.tagName.toLowerCase()).toBe('svg');
});

it('次の週では新しい日を読み、前の週の時刻を残さない', async () => {
  open();
  fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));
  fireEvent.click(screen.getByRole('button',{name:'次の週'}));
  await waitFor(()=>expect(seat.availability).toHaveBeenCalledWith('st','2026-10-12',2,null));
  await waitFor(()=>expect(screen.getByRole('radio',{name:'19:00 空きあり'}).getAttribute('aria-checked')).toBe('false'));
});

it('別の週の空きの読み込みに失敗したら、その週を読み直せる', async () => {
  let fail=true;
  vi.mocked(seat.availability).mockImplementation(async (_s,date,guestCount) => {
    if(date==='2026-10-12' && fail) throw err(500,'unavailable');
    return {success:true,data:{storeId:'st',date,guestCount,slots:slots(date),cancelDeadlineMinutesBefore:120,cutoffMinutesBefore:60}};
  });
  open();
  await screen.findByRole('radio',{name:'19:00 空きあり'});
  fireEvent.click(screen.getByRole('button',{name:'次の週'}));
  expect(await screen.findByText(/日付の空きを読み込めませんでした/)).toBeTruthy();
  fail=false;
  fireEvent.click(screen.getByRole('button',{name:'もう一度読み込む'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'10月12日 空きあり'})).toHaveProperty('disabled',false));
});

it('カレンダーで別の月へ移ると日時の選択が外れて次へを押せず、戻っても勝手に復活しない', async () => {
  open();
  fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));
  expect(screen.getByRole('button',{name:'この時刻で進む'})).toHaveProperty('disabled',false);
  fireEvent.click(screen.getByRole('radio',{name:'カレンダー'}));
  expect(await screen.findByText('2026年10月')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'次の月'}));
  expect(await screen.findByText('2026年11月')).toBeTruthy();
  expect(screen.queryByRole('radio',{name:'19:00 空きあり'})).toBeNull();
  expect(screen.getByRole('button',{name:'この時刻で進む'})).toHaveProperty('disabled',true);
  expect(screen.getByText('日を選んでください')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'前の月'}));
  expect(await screen.findByText('2026年10月')).toBeTruthy();
  expect((await screen.findByRole('button',{name:'10月7日 空きあり'})).getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('radio',{name:'19:00 空きあり'})).toBeNull();
  expect(screen.getByRole('button',{name:'この時刻で進む'})).toHaveProperty('disabled',true);
  expect(screen.getByText('日を選んでください')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'10月8日 空きあり'}));
  fireEvent.click(await screen.findByRole('radio',{name:'19:00 空きあり'}));
  expect(screen.getByRole('button',{name:'この時刻で進む'})).toHaveProperty('disabled',false);
});

it('週を移ると直ちに選択が外れ、新しい週の空きを読み込んでいるあいだ次へを押せない', async () => {
  const pending: Array<() => void> = [];
  vi.mocked(seat.availability).mockImplementation((_s, date, guestCount) => {
    const response = { success: true as const, data: { storeId: 'st', date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } };
    if (date >= '2026-10-13') {
      return new Promise((resolve) => { pending.push(() => resolve(response)); });
    }
    return Promise.resolve(response);
  });
  open();
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByRole('button', { name: '次の週' }));
  expect(screen.queryByRole('radio', { name: '19:00 空きあり' })).toBeNull();
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', true);
  expect(await screen.findByText('空きを読み込んでいます…')).toBeTruthy();
  await act(async () => {
    while (pending.length) pending.shift()!();
  });
  expect((await screen.findByRole('radio', { name: '19:00 空きあり' })).getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', true);
});

it('人数やコースを変えた直後の読み込み中は次へを押せない', async () => {
  const pendingGuests: Array<() => void> = [];
  const pendingCourse: Array<() => void> = [];
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [{ id: 'c1', name: '見本コース', durationMinutes: 90, price: 3000, allergens: [], photoUrl: null }] });
  vi.mocked(seat.availability).mockImplementation((_s, date, guestCount, courseId) => {
    const response = { success: true as const, data: { storeId: 'st', date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } };
    if (courseId === 'c1') return new Promise((resolve) => { pendingCourse.push(() => resolve(response)); });
    if (guestCount === 3) return new Promise((resolve) => { pendingGuests.push(() => resolve(response)); });
    return Promise.resolve(response);
  });
  open();
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByRole('radio', { name: '3名' }));
  expect(screen.queryByRole('radio', { name: '19:00 空きあり' })).toBeNull();
  expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', true);
  await act(async () => {
    while (pendingGuests.length) pendingGuests.shift()!();
  });
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
  fireEvent.click(await screen.findByRole('button', { name: /見本コース/ }));
  expect(screen.getByRole('button', { name: 'コースを選んで進む' })).toHaveProperty('disabled', true);
  await act(async () => {
    while (pendingCourse.length) pendingCourse.shift()!();
  });
  await waitFor(() => expect(screen.getByRole('button', { name: 'コースを選んで進む' })).toHaveProperty('disabled', false));
});
