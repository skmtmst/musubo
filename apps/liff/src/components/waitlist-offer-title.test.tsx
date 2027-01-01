// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CustomerBookingWaitlist, CustomerSeatWaitlist } from '@line-crm/shared';
import WaitlistOfferSheet from './waitlist-offer-sheet.js';
const mocks = vi.hoisted(() => ({ bookingWaitlists: vi.fn(), seatWaitlists: vi.fn(), acceptWaitlist: vi.fn(), acceptSeatWaitlist: vi.fn(), cancelWaitlist: vi.fn(), cancelSeatWaitlist: vi.fn() }));
vi.mock('../lib/api.js', () => ({ api: mocks }));
vi.mock('./booking-payment.js', () => ({ default: () => <h2>既存の支払い部品</h2> }));
const person: CustomerBookingWaitlist = { id: 'w', staff_id: 's', menu_id: 'm', starts_at: '2026-11-02T03:00:00Z', status: 'invited', hold_expires_at: '2026-11-01T03:30:00Z', hold_minutes: 30, created_at: '2026-11-01', menu_name: 'カット', staff_name: '担当A' };
const seatEntry: CustomerSeatWaitlist = { id: 'w', store_id: 'store', store_name: '駅前店', guest_count: 2, starts_at: person.starts_at, ends_at: '2026-11-02T04:00:00Z', status: 'invited', hold_expires_at: person.hold_expires_at, hold_minutes: 30, created_at: person.created_at };
function setup(seat: boolean, status: CustomerBookingWaitlist['status'] = 'invited', expires: string | null = person.hold_expires_at) {
  const get = seat ? mocks.seatWaitlists : mocks.bookingWaitlists;
  get.mockResolvedValue({ waitlist: [{ ...(seat ? seatEntry : person), status, hold_expires_at: expires }] });
  return get;
}
function draw(seat: boolean, decline = false) { const close = vi.fn(); render(<WaitlistOfferSheet id="w" seat={seat} decline={decline} onClose={close} />); return close; }
beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-01T03:00:00Z')); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe.each([false, true])('案内の見出し（席=%s）', seat => {
  it.each([
    ['waiting', null, '空きの案内を待っています', 'まだ空きの案内を待っています。'],
    ['converted', null, 'この案内は予約になりました', 'ご予約の確認・取り消しは、予約の一覧からできます。'],
    ['converted', '2026-11-01T03:30:00Z', 'この案内は予約になりました', 'ご予約の確認・取り消しは、予約の一覧からできます。'],
    ['cancelled', null, 'この待ちは終了しました', 'この待ちは終わりました。仮押さえはありません。'],
    ['finished', null, 'この待ちは終了しました', 'この待ちは終わりました。仮押さえはありません。'],
    ['cancelled', '2026-11-01T02:30:00Z', 'この待ちは終了しました', 'この待ちは終わりました。仮押さえはありません。'],
    ['finished', '2026-11-01T02:30:00Z', '仮押さえの期限が切れました', '仮押さえは11:30で終わりました。別の日時を選んで予約してください。'],
    ['invited', '2026-11-01T02:59:59Z', '仮押さえの期限が切れました', '仮押さえは11:59で終わりました。別の日時を選んで予約してください。'],
    ['invited', null, 'この待ちは終了しました', 'この待ちは終わりました。仮押さえはありません。'],
  ] as const)('%s/%sは現在の状態を見出しにする', async (status, expires, title, body) => {
    setup(seat, status, expires); draw(seat); await screen.findByText(body);
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
  });
  it('読み込み中は確認中の見出しで予約操作を出さない', () => {
    (seat ? mocks.seatWaitlists : mocks.bookingWaitlists).mockReturnValue(new Promise(() => {})); draw(seat);
    expect(screen.getByRole('heading', { name: '案内を確認しています' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
  });
  it('失敗と該当なしは空きの案内にせず、同じIDで再読込する', async () => {
    const get = setup(seat); get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ waitlist: [] }); draw(seat);
    await screen.findByRole('alert'); expect(screen.getByRole('heading', { name: '案内を確認できません' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'もう一度' })); await screen.findByText('この案内が見つかりません。お店から案内が届いたご本人のLINEで、もう一度開いてください。');
    expect(screen.getByRole('heading', { name: '案内を確認できません' })).toBeTruthy(); expect(get.mock.calls).toEqual([['w'], ['w']]);
  });
  it('有効招待と見送りは従来の見出しと操作を保つ', async () => {
    setup(seat); const close = draw(seat, true); await screen.findByRole('timer');
    expect(screen.getByRole('heading', { name: '今回は見送る' })).toBeTruthy(); expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '閉じる' }).at(-1)!); expect(close).toHaveBeenCalledTimes(1);
  });
  it('期限を過ぎると見出しも有効招待を示さなくなる', async () => {
    setup(seat); draw(seat); await screen.findByRole('timer'); expect(screen.getByRole('heading', { name: '空きが出ました' })).toBeTruthy();
    vi.setSystemTime(new Date('2026-11-01T03:30:00Z'));
    await waitFor(() => expect(screen.getByRole('heading', { name: '仮押さえの期限が切れました' })).toBeTruthy(), { timeout: 3000 });
    expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
  });
  it('期限が切れた後に見送りを開いた人には、手続きが要らない事を伝える', async () => {
    setup(seat, 'finished', '2026-11-01T02:30:00Z'); draw(seat, true);
    expect(await screen.findByText('仮押さえは11:30で終わりました。見送りの手続きは要りません。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '今回は見送る' })).toBeNull();
  });
  it('通信断では結果不明を伝え、同じ画面から予約を再送させない', async () => {
    setup(seat); const accept = seat ? mocks.acceptSeatWaitlist : mocks.acceptWaitlist;
    let reject: (error: Error) => void = () => {};
    accept.mockReturnValueOnce(new Promise((_, no) => { reject = no; }));
    draw(seat); fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
    expect(screen.getByRole('heading', { name: '手続き中です' })).toBeTruthy();
    reject(new Error('offline')); await screen.findByText(/結果を確認できませんでした/);
    expect(screen.getByText(/予約の状態を確認/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
    expect(accept).toHaveBeenCalledTimes(1);
  });
});
it('予約後の支払いは既存部品に任せ、空きの案内を見出しに残さない', async () => {
  setup(false); mocks.acceptWaitlist.mockResolvedValue({ booking_id: 'b', status: 'requested', payment: { id: 'p', status: 'unpaid' } }); draw(false);
  fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' })); await screen.findByText('既存の支払い部品');
  expect(screen.getAllByRole('heading')).toHaveLength(1);
  expect(screen.getByRole('heading', { name: '既存の支払い部品' })).toBeTruthy();
});
it('取り消し済みの席予約を確定済みと表示しない', async () => {
  setup(true); mocks.acceptSeatWaitlist.mockResolvedValue({ reservation_id: 'r', status: 'cancelled' }); draw(true);
  fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
  await screen.findByText(/予約は取り消されています/);
  expect(screen.queryByText('予約が確定しました。')).toBeNull();
});
it('期限切れなら次の日時を選ぶよう案内し、再送を止める', async () => {
  setup(true); mocks.acceptSeatWaitlist.mockRejectedValue({ body: { error: 'offer_expired' } }); draw(true);
  fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
  await screen.findByText(/期限が切れました。別の日時/);
  expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
});
it('不明な席予約の状態は確定と断定せず確認先を案内する', async () => {
  setup(true); mocks.acceptSeatWaitlist.mockResolvedValue({ reservation_id: 'r', status: 'pending' }); draw(true);
  fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
  await screen.findByText(/予約の状態を確認/);
  expect(screen.queryByText('予約が確定しました。')).toBeNull();
});

it.each([
  ['confirmed', '予約が確定しました。'],
  ['pending', '予約は確認待ちです。予約の状態を確認してください。'],
  ['seated', 'この予約は来店中です。予約の状態を確認してください。'],
  ['visited', 'この予約は来店済みです。予約の状態を確認してください。'],
  ['cancelled', 'この予約は取り消されています。別の日時を選んで予約してください。'],
  ['no_show', 'この予約は来店なしとして記録されています。予約の状態を確認してください。'],
  ['unexpected', '予約の状態を確認できませんでした。予約の状態を確認してください。'],
])('席の %s を正しく表示する', async (status, text) => {
  setup(true); mocks.acceptSeatWaitlist.mockResolvedValue({ reservation_id: 'r', status }); draw(true);
  fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
  await screen.findByText(text);
  if (status !== 'confirmed') expect(screen.queryByText('予約が確定しました。')).toBeNull();
});
it.each([
  ['requested', '予約を受け付けました。担当の確認をお待ちください。'],
  ['confirmed', '予約が確定しました。'],
  ['cancelled', 'この予約は取り消されています。別の日時を選んで予約してください。'],
  ['expired', 'この予約の期限は切れています。別の日時を選んで予約してください。'],
  ['rejected', 'この予約は受け付けられませんでした。別の日時を選んで予約してください。'],
  ['completed', 'この予約は終了しています。予約の状態を確認してください。'],
  ['no_show', 'この予約は欠席として記録されています。予約の状態を確認してください。'],
  ['unexpected', '予約の状態を確認できませんでした。予約の状態を確認してください。'],
])('個人の %s を正しく表示し、終了した予約を支払いへ進めない', async (status, text) => {
  setup(false); mocks.acceptWaitlist.mockResolvedValue({ booking_id: 'b', status, ...(!['requested', 'confirmed'].includes(status) ? { payment: { id: 'p', status: 'unpaid' } } : {}) }); draw(false);
  fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
  await screen.findByText(text);
  expect(screen.queryByText('既存の支払い部品')).toBeNull();
});
