// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { defaultRestaurantReservationForm,type RestaurantCustomerBooking,type RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 席の予約のアレルギー（押す欄＋下の窓）。
 * - ［決定］の時だけ反映し、閉じる・Escape・端末の戻るは開く前に戻す（予約の段は戻さない）
 * - 何も選ばず決定・全部外す＝未回答。必須で未回答は欄の下だけに出し、窓は勝手に開かない
 * - お店の候補が変わって断られたら読み直して送り直す。確定済みとぶつかったら受付済みへ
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
    availabilityWeek: vi.fn(async(storeId:string,dates:string[],guestCount:number,courseId?:string|null)=>{
      const {restaurantBookingApi}=await import('../../lib/api.js');
      const data=await Promise.all(dates.map(date=>restaurantBookingApi.availability(storeId,date,guestCount,courseId).then(r=>r.data).catch(error=>{if(error?.status===400)return null;return {error:'unavailable' as const};})));
      return {success:true as const,data};
    }), availability: vi.fn(),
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
function allergyErr(code: string, message: string) {
  return Object.assign(new Error('API 400'), { status: 400, code, fields: { allergies: [message] }, body: { success: false, error: code, message, fields: { allergies: [message] } } });
}
function err(status: number, error: string) {
  return Object.assign(new Error(`API ${status}`), { status, body: { success: false, error } });
}

function open(entry = '/restaurant/reserve/tok?guestCount=2') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<SeatReserve />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.bookingSettings).mockResolvedValue({liff_date_view:'list',booking_window_days:60});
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

const OPTIONS = ['卵', '乳', 'えび'];
function linkWith(options: string[] | null = OPTIONS, required = false) {
  const definition = defaultRestaurantReservationForm();
  if (required) definition.fields = definition.fields.map(field => field.id === 'allergy' ? { ...field, required: true } : field);
  return { success: true as const, data: { id: 'st', name: '食堂', timezone: 'Asia/Tokyo', reservationForm: { version: 2, definition }, ...(options ? { allergyOptions: options } : {}) } };
}
async function toConfirm() {
  open();
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
  await screen.findByText('ご予約の内容');
}
const picker = () => screen.getByRole('button', { name: /アレルギー/ });
/** 窓は押した後に読むので、選ぶ欄が出るまで待ってから窓を返す。 */
async function openSheet() {
  fireEvent.click(picker());
  await screen.findByRole('group', { name: 'アレルギー' });
  return screen.getByRole('dialog', { name: 'アレルギー' });
}
function check(sheet: HTMLElement, name: string) { fireEvent.click(within(sheet).getByRole('checkbox', { name })); }
function decide(sheet: HTMLElement) { fireEvent.click(within(sheet).getByRole('button', { name: '決定' })); }

beforeEach(() => {
  vi.mocked(seat.link).mockResolvedValue(linkWith());
  vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
  vi.mocked(seat.confirm).mockResolvedValue({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null }) });
});

describe('アレルギーの押す欄と窓', () => {
  // 窓を閉じた後の履歴の戻しは少しの間だけ受け止めるので、ほかの試験より先に置く。
  it('端末の戻るは窓だけを閉じ、予約の段と開く前の選択はそのまま', async () => {
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, '乳');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('ご予約の内容')).toBeTruthy();
    expect(picker().textContent).toContain('選んでください');
  });

  it('最初は窓を出さず「選んでください」。押すとお店の候補・なし・そのほかが並ぶ', async () => {
    vi.mocked(seat.link).mockResolvedValue(linkWith(['卵', 'そば']));
    await toConfirm();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(picker().textContent).toContain('選んでください');
    expect(picker().getAttribute('aria-haspopup')).toBe('dialog');
    const sheet = await openSheet();
    expect(within(sheet).getByText('複数選べます。ない方は「アレルギーなし」を選んでください')).toBeTruthy();
    expect(within(sheet).getAllByRole('checkbox').map(box => box.closest('label')?.textContent)).toEqual(['アレルギーなし', '卵', 'そば', 'そのほか（自由に書く）']);
  });

  it('お店の候補を読めなかった時は既定の候補を並べる', async () => {
    vi.mocked(seat.link).mockResolvedValue(linkWith(null));
    await toConfirm();
    const sheet = await openSheet();
    expect(within(sheet).getByRole('checkbox', { name: '小麦' })).toBeTruthy();
  });

  it('［決定］の時だけ反映し、閉じる・Escape は開く前に戻す。開き直すと前の選択が選ばれている', async () => {
    await toConfirm();
    let sheet = await openSheet();
    check(sheet, '卵'); check(sheet, 'えび'); decide(sheet);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(picker().textContent).toBe('卵、えび');
    sheet = await openSheet();
    expect(within(sheet).getByRole('checkbox', { name: '卵' })).toHaveProperty('checked', true);
    check(sheet, '乳');
    fireEvent.click(within(sheet).getByRole('button', { name: '閉じる' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(picker().textContent).toBe('卵、えび');
    sheet = await openSheet();
    expect(within(sheet).getByRole('checkbox', { name: '乳' })).toHaveProperty('checked', false);
    check(sheet, 'アレルギーなし');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(picker().textContent).toBe('卵、えび');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(vi.mocked(seat.confirm).mock.calls[0]![2]).toMatchObject({ allergies: [{ kind: 'option', value: '卵' }, { kind: 'option', value: 'えび' }] });
  });

  it('何も選ばず決定・全部外して決定は未回答のまま（allergies は空の配列で明示して送る）。「なし」はほかと同時に選べない', async () => {
    await toConfirm();
    let sheet = await openSheet();
    decide(sheet);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(picker().textContent).toContain('選んでください');
    sheet = await openSheet();
    check(sheet, '卵'); check(sheet, 'アレルギーなし');
    expect(within(sheet).getByRole('checkbox', { name: '卵' })).toHaveProperty('checked', false);
    check(sheet, '乳');
    expect(within(sheet).getByRole('checkbox', { name: 'アレルギーなし' })).toHaveProperty('checked', false);
    decide(sheet);
    await waitFor(() => expect(picker().textContent).toBe('乳'));
    sheet = await openSheet();
    check(sheet, '乳'); decide(sheet);
    await waitFor(() => expect(picker().textContent).toContain('選んでください'));
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    const sent = vi.mocked(seat.confirm).mock.calls[0]![2];
    expect(sent).toHaveProperty('allergies', []);
    expect(sent).not.toHaveProperty('allergyNote');
    expect(screen.getByText('アレルギー').nextElementSibling?.textContent).toBe('未回答');
  });

  it('そのほかが空のまま決定すると閉じずに知らせ、書けば「その他：」で反映する', async () => {
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, 'そのほか（自由に書く）');
    decide(sheet);
    expect(await within(sheet).findByText('そのほかのアレルギーを書いてください')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'アレルギー' })).toBeTruthy();
    const input = within(sheet).getByRole('textbox', { name: 'そのほかのアレルギー' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'キウイ' } });
    decide(sheet);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(picker().textContent).toBe('その他：キウイ');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(vi.mocked(seat.confirm).mock.calls[0]![2]).toMatchObject({ allergies: [{ kind: 'other', value: 'キウイ' }] });
  });

  it.each([
    ['ちょうど100', 'あ'.repeat(100), 100], ['101', 'あ'.repeat(101), 101], ['「その他：」＋100', `その他：${'あ'.repeat(100)}`, 100],
    ['98文字＋「…」', `${'あ'.repeat(98)}…`, 101], ['97文字＋「㈱」', `${'あ'.repeat(97)}㈱`, 100], ['99文字＋「℃」', `${'あ'.repeat(99)}℃`, 101],
    ['絵文字（あ＋99）', `あ${'😀'.repeat(99)}`, 100], ['「ｶﾞ」×100', 'ｶﾞ'.repeat(100), 100], ['「ｶﾞ」×101', 'ｶﾞ'.repeat(101), 101],
  ] as const)('そのほかの文字数：%s は、出す数字と決める時の確かめが同じ', async (_name, value, length) => {
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, 'そのほか（自由に書く）');
    const input = within(sheet).getByRole('textbox', { name: 'そのほかのアレルギー' });
    fireEvent.change(input, { target: { value } });
    // 打てる長さは縛らない（送る時の確かめと同じ数え方で、画面の数字に出す）
    expect((input as HTMLInputElement).value).toBe(value);
    expect(within(sheet).getByText(`${length}/100文字`)).toBeTruthy();
    decide(sheet);
    if (length <= 100) await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    else {
      expect(await within(sheet).findByText('そのほかのアレルギーは100文字以内で書いてください')).toBeTruthy();
      expect(screen.getByRole('dialog', { name: 'アレルギー' })).toBeTruthy();
    }
  });

  it('必須で未回答の時は欄の下だけに知らせ、窓は開かない。選べば消える', async () => {
    vi.mocked(seat.link).mockResolvedValue(linkWith(OPTIONS, true));
    await toConfirm();
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    expect(await screen.findAllByText('アレルギーを選んでください')).toHaveLength(1);
    expect(picker().getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seat.confirm).not.toHaveBeenCalled();
    vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null, allergies: [{ kind: 'option', value: 'なし' }] }) });
    const sheet = await openSheet();
    check(sheet, 'アレルギーなし'); decide(sheet);
    await waitFor(() => expect(screen.queryByText('アレルギーを選んでください')).toBeNull());
    expect(picker().textContent).toBe('アレルギーなし');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(vi.mocked(seat.confirm).mock.calls[0]![2]).toMatchObject({ allergies: [{ kind: 'option', value: 'なし' }] });
    expect(screen.getByText('アレルギー').nextElementSibling?.textContent).toBe('なし');
  });

  it('お店の候補が変わって断られたら読み直し、候補から外れた物は「そのほか」で送り直す', async () => {
    vi.mocked(seat.confirm)
      .mockRejectedValueOnce(allergyErr('allergy_option_unavailable', 'お店のアレルギーの選択肢が変わりました'))
      .mockResolvedValue({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null, allergies: [{ kind: 'option', value: '卵' }, { kind: 'other', value: 'えび' }] }) });
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, '卵'); check(sheet, 'えび'); decide(sheet);
    vi.mocked(seat.link).mockResolvedValue(linkWith(['卵', '乳']));
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    expect(await screen.findByText('お店のアレルギーの選択肢が変わりました。内容を確かめて、もう一度「予約する」を押してください')).toBeTruthy();
    // 選んだ内容は消えない
    expect(picker().textContent).toBe('卵、えび');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(vi.mocked(seat.confirm).mock.calls[1]![2]).toMatchObject({ allergies: [{ kind: 'option', value: '卵' }, { kind: 'other', value: 'えび' }] });
    expect(screen.getByText('アレルギー').nextElementSibling?.textContent).toBe('卵、その他：えび');
  });

  it('二度目も断られたら、候補を確かめずに「なし」以外をすべて「そのほか」で送る', async () => {
    const rejected = () => allergyErr('allergy_option_unavailable', 'お店のアレルギーの選択肢が変わりました');
    vi.mocked(seat.confirm).mockRejectedValueOnce(rejected()).mockRejectedValueOnce(rejected())
      .mockResolvedValue({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null }) });
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, '卵'); decide(sheet);
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      await screen.findByText(/お店のアレルギーの選択肢が変わりました/);
      await waitFor(() => expect(screen.getByRole('button', { name: '予約を確定する' })).toHaveProperty('disabled', false));
    }
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(vi.mocked(seat.confirm).mock.calls[2]![2]).toMatchObject({ allergies: [{ kind: 'other', value: '卵' }] });
  });

  it('確定済みの予約とぶつかったら受付済みへ進み、アレルギーが同じならあとの変更が届いていないことだけを知らせる', async () => {
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(409, 'request_conflict'));
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [held({ status: 'confirmed', version: 4, holdExpiresAt: null, allergies: [{ kind: 'option', value: '卵' }] })] });
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, '卵'); decide(sheet);
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(screen.getByText('ご予約はすでに受け付けています。あとから変えた内容はお店に届いていません。変える場合はお店へご連絡ください。')).toBeTruthy();
    // お店に届いている方（卵）を見せる
    expect(screen.getByText('アレルギー').nextElementSibling?.textContent).toBe('卵');
  });

  it('確定済みの予約へ違うアレルギーをもう一度送ったら、保存済みの内容のままであることを入っている内容で伝える（少ない・全部なし）', async () => {
    for (const [pick, saved, shown] of [[['卵'], [{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }], 'えび、卵'], [[], [{ kind: 'option', value: 'えび' }], 'えび']] as const) {
      cleanup();
      vi.mocked(seat.confirm).mockReset().mockRejectedValueOnce(Object.assign(new Error('API 409'), { status: 409, body: { success: false, error: 'request_conflict', savedAllergies: saved, savedAllergyNote: shown } }));
      vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [held({ status: 'confirmed', version: 4, holdExpiresAt: null, allergies: [...saved] })] });
      await toConfirm();
      if (pick.length) { const sheet = await openSheet(); for (const name of pick) check(sheet, name); decide(sheet); }
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      await screen.findByText('ご予約を受け付けました');
      expect(screen.getByText(`ご予約はすでに受け付けています。アレルギーは前の内容（${shown}）のままです。変えたい時はお店へご連絡ください。`)).toBeTruthy();
      expect(vi.mocked(seat.confirm).mock.calls[0]![2]).toHaveProperty('allergies', pick.map(value => ({ kind: 'option', value })));
      expect(screen.getByText('アレルギー').nextElementSibling?.textContent).toBe(shown);
    }
  });

  it('同時に送って版で負けた時も、お店に入っている内容と違えば前の内容のままと伝える', async () => {
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(409, 'version_conflict'));
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [held({ status: 'confirmed', version: 4, holdExpiresAt: null, allergies: [{ kind: 'option', value: 'なし' }] })] });
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, 'えび'); decide(sheet);
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(screen.getByText('ご予約はすでに受け付けています。アレルギーは前の内容（なし）のままです。変えたい時はお店へご連絡ください。')).toBeTruthy();
  });

  it('お店の「なし」に同じ品目が足された記録は、品目が同じなら「前の内容のまま」と言わない', async () => {
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(409, 'version_conflict'));
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [held({ status: 'confirmed', version: 4, holdExpiresAt: null, allergies: [{ kind: 'option', value: 'なし' }, { kind: 'option', value: 'えび' }] })] });
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, 'えび'); decide(sheet);
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(screen.getByText('ご予約はすでに受け付けています。あとから変えた内容はお店に届いていません。変える場合はお店へご連絡ください。')).toBeTruthy();
    expect(screen.getByText('アレルギー').nextElementSibling?.textContent).toBe('えび');
  });

  it('書き方・「なし」の矛盾で断られたら欄の下に理由を出し、候補は読み直さない', async () => {
    for (const [code, message] of [['invalid_allergy_text', 'そのほかのアレルギーは100文字以内で書いてください'], ['allergy_none_with_others', '「アレルギーなし」とほかのアレルギーは一緒に選べません']] as const) {
      cleanup();
      vi.mocked(seat.link).mockClear();
      vi.mocked(seat.confirm).mockReset().mockRejectedValueOnce(allergyErr(code, message));
      await toConfirm();
      const linkCalls = vi.mocked(seat.link).mock.calls.length;
      const sheet = await openSheet();
      check(sheet, '卵'); decide(sheet);
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      expect(await screen.findAllByText(message)).toHaveLength(1);
      expect(picker().getAttribute('aria-invalid')).toBe('true');
      expect(screen.queryByText(/お店のアレルギーの選択肢が変わりました/)).toBeNull();
      expect(vi.mocked(seat.link).mock.calls.length).toBe(linkCalls);
      expect(picker().textContent).toBe('卵');
    }
  });

  it('送っている間は押す欄を押せない', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof seat.confirm>>) => void;
    vi.mocked(seat.confirm).mockImplementation(() => new Promise(r => { resolve = r; }));
    await toConfirm();
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(picker()).toHaveProperty('disabled', true));
    await act(async () => { resolve({ success: true, data: held({ status: 'confirmed', version: 4, holdExpiresAt: null }) }); });
    await screen.findByText('ご予約を受け付けました');
  });

  it('窓を開いている間にお取り置きの時間が切れても、選んだ内容は［決定］で残り、予約するは押せない', async () => {
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held({ holdExpiresAt: new Date(Date.now() + 60000).toISOString() }) });
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, 'えび');
    act(() => { vi.setSystemTime(new Date(Date.now() + 120000)); });
    await waitFor(() => expect(screen.getByRole('button', { name: '予約を確定する' })).toHaveProperty('disabled', true), { timeout: 3000 });
    expect(screen.getByRole('dialog', { name: 'アレルギー' })).toBeTruthy();
    decide(sheet);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(picker().textContent).toBe('えび');
    expect(screen.getByText('お取りしていた時間が過ぎました。時刻を選び直してください。')).toBeTruthy();
    expect(seat.confirm).not.toHaveBeenCalled();
  });

  it('自分の予約では、予約済みの行にだけ答えを省略せずに出す（前に文字で入った答えはそのまま・未回答と「なし」を分ける）', async () => {
    const day = (h: number) => new Date(`2026-10-20T${h}:00:00+09:00`).toISOString();
    vi.mocked(seat.link).mockResolvedValue({ ...linkWith(), data: { ...linkWith().data, initial: { dates: [], courses: [], availability: [], mineOnly: true, cancelDeadlineMinutesBefore: 120, bookings: [
      held({ id: 'a', status: 'confirmed', startsAt: day(17), endsAt: day(19), holdExpiresAt: null, allergyNote: '甲殻類全般（えびは少量なら可）' }),
      held({ id: 'b', status: 'confirmed', startsAt: day(18), endsAt: day(20), holdExpiresAt: null, allergies: [{ kind: 'option', value: 'なし' }] }),
      held({ id: 'c', status: 'confirmed', startsAt: day(19), endsAt: day(21), holdExpiresAt: null }),
      held({ id: 'd', status: 'pending', startsAt: day(20), endsAt: day(22) }),
    ] } } } as never);
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [] });
    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    expect(await screen.findByText('アレルギー：甲殻類全般（えびは少量なら可）')).toBeTruthy();
    expect(screen.getByText('アレルギー：なし')).toBeTruthy();
    expect(screen.getAllByText(/^アレルギー：/)).toHaveLength(3);
    expect(screen.getByText('アレルギー：未回答').className).not.toContain('truncate');
  });

  it('受け付けましたの画面でも、長いアレルギーの答えを省略せず折り返して出す', async () => {
    const longAllergies = [
      { kind: 'option' as const, value: '卵' },
      { kind: 'option' as const, value: '乳' },
      { kind: 'option' as const, value: 'えび' },
      { kind: 'other' as const, value: 'キウイ、くるみ、カシューナッツ、ごま' },
    ];
    vi.mocked(seat.confirm).mockResolvedValueOnce({
      success: true,
      data: held({ status: 'confirmed', version: 4, holdExpiresAt: null, allergies: longAllergies }),
    });
    await toConfirm();
    const sheet = await openSheet();
    check(sheet, '卵');
    check(sheet, '乳');
    check(sheet, 'えび');
    check(sheet, 'そのほか（自由に書く）');
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'そのほかのアレルギー' }), {
      target: { value: 'キウイ、くるみ、カシューナッツ、ごま' },
    });
    decide(sheet);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    const allergyValue = screen.getByText('アレルギー').nextElementSibling as HTMLElement;
    expect(allergyValue.textContent).toBe('卵、乳、えび、その他：キウイ、くるみ、カシューナッツ、ごま');
    expect(allergyValue.className).not.toContain('truncate');
    expect(allergyValue.className).toContain('break-words');
    const storeValue = screen.getByText('お店').nextElementSibling as HTMLElement;
    expect(storeValue.className).toContain('truncate');
  });
});
