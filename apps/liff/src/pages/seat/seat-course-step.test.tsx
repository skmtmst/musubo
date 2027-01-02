// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, UNSAFE_createMemoryHistory, unstable_HistoryRouter as HistoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import type { RestaurantCustomerBooking, RestaurantCustomerCourse, RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 席の予約の段（人数・日時 → コース → 確認）。
 * - コースは日時の次の別の段。写真カードで選び、替えたらその日の空きを読み直す
 * - 同じ時刻が空いていれば保ち、空いていなければ日時を選び直す道を出す
 * - 仮押さえはコースの段の「次へ」。確認から戻るときは古い仮押さえを返してから取り直す
 * - 担当を選ぶ段は飲食には出さない
 */

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => ({
  api: {
    customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountName: '見本 アカウント' } }),
    bookingSettings: vi.fn().mockResolvedValue({}),
    seatWaitlists: vi.fn().mockResolvedValue({ waitlist: [] }),
    registerSeatWaitlist: vi.fn(),
    cancelSeatWaitlist: vi.fn(),
  },
  restaurantBookingApi: {
    link: vi.fn(),
    menu: vi.fn(),
    courses: vi.fn(),
    referrals: vi.fn().mockResolvedValue({ success: true, data: [] }),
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

const { restaurantBookingApi: seat } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');

/** 席のみの空きは 150 分（店の今の長さを画面が決め打ちしないことを確かめる）。 */
const SEAT_ONLY_MINUTES = 150;
const COURSES: RestaurantCustomerCourse[] = [
  { id: 'season', name: '季節のコース', price: 8800, durationMinutes: 120, allergens: [], photoUrl: 'https://media.example/course-season.jpg' },
  { id: 'long', name: 'ゆったりコース', price: 12000, durationMinutes: 180, allergens: [], photoUrl: null },
];

/** 18:00・19:00 は空き、19:30 は満席。ゆったりコースは長いので 19:00 も空かない。 */
function slots(date: string, courseId: string | null): RestaurantCustomerSlot[] {
  const minutes = courseId ? COURSES.find((c) => c.id === courseId)!.durationMinutes : SEAT_ONLY_MINUTES;
  return ['18:00', '19:00', '19:30'].map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    const open = hm === '18:00' || (hm === '19:00' && courseId !== 'long');
    return {
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + minutes * 60000).toISOString(),
      available: open,
      remainingTables: open ? 3 : 0,
      seatTypes: open ? ['table'] : [],
    };
  });
}
function held(over: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'hold-1',
    storeId: 'st',
    startsAt: '2026-10-07T10:00:00.000Z',
    endsAt: '2026-10-07T12:00:00.000Z',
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

let lastSearch = '';
let go: NavigateFunction = () => {};
function RouterProbe() {
  const location = useLocation();
  lastSearch = location.search;
  go = useNavigate();
  return null;
}
function open(entry = '/restaurant/reserve/tok?guestCount=2') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<><SeatReserve /><RouterProbe /></>} />
      </Routes>
    </MemoryRouter>,
  );
}
/**
 * ルーターは URL の反映を後回しにする（startTransition）ので、画面の段が先に変わり URL が後から届く。
 * その間を試験で止めて開ける入口。MemoryRouter と同じ履歴と同じルーターの作りで、URL の知らせだけを止められる。
 * hold の後の知らせは貯め、releaseOne で古い順に1つずつ、release で残りを全部渡す。navigations は履歴への書き込みの順。
 */
function openWithUrlLag(entry = '/restaurant/reserve/tok?guestCount=2') {
  const history = UNSAFE_createMemoryHistory({ initialEntries: [entry], v5Compat: true });
  const navigations: string[] = [];
  const waiting: Array<() => void> = [];
  let holding = false;
  const listen = history.listen.bind(history);
  history.listen = (listener) => listen((update) => {
    navigations.push(`${update.action} ${update.location.search}`);
    if (holding) waiting.push(() => listener(update));
    else listener(update);
  });
  render(
    <HistoryRouter history={history}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<><SeatReserve /><RouterProbe /></>} />
      </Routes>
    </HistoryRouter>,
  );
  return {
    navigations,
    hold: () => { holding = true; },
    releaseOne: () => act(async () => { waiting.shift()?.(); }),
    release: () => act(async () => { holding = false; for (const run of waiting.splice(0)) run(); }),
  };
}
/** その文字が一度でも画面に出たかを、出てすぐ消えた場合も含めて記録する。 */
function watchText(text: string) {
  let seen = false;
  const look = (node: Node | null) => { if (node?.textContent?.includes(text)) seen = true; };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      record.addedNodes.forEach(look);
      if (record.type === 'characterData') look(record.target);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return { seen: () => seen, stop: () => observer.disconnect() };
}
const urlStep = () => new URLSearchParams(lastSearch).get('step');
function stepLabels(): string[] {
  const list = screen.getByRole('list', { name: '予約の手順' });
  return within(list).getAllByRole('listitem').map((item) => item.textContent!.replace(/\s+/g, ' ').trim());
}
function currentStep(): string | undefined {
  return document.querySelector('[aria-label="予約の手順"] [aria-current="step"]')?.textContent?.replace(/\s+/g, ' ').trim();
}
function headerTitle(): string {
  return within(screen.getByRole('banner')).getAllByText(/./)[0]!.textContent!.trim();
}
async function toCourseStep(time = '19:00 空きあり') {
  fireEvent.click(await screen.findByRole('radio', { name: time }));
  fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
  await screen.findByRole('heading', { name: 'コースを選んでください' });
}
async function nextEnabled(): Promise<HTMLElement> {
  const next = await screen.findByRole('button', { name: 'このコースで進む' });
  await waitFor(() => expect(next).toHaveProperty('disabled', false));
  return next;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
  lastSearch = '';
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '見本 本店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: COURSES });
  vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount, courseId) => ({
    success: true,
    data: { storeId: 'st', date, guestCount, slots: slots(date, courseId ?? null), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
  }));
  vi.mocked(seat.cancel).mockResolvedValue({ success: true, data: held({ status: 'cancelled' }) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'scrollY');
});

describe('席の予約の段：人数・日時 → コース → 確認', () => {
  it('3段の帯・題は全段「ご予約」・段ごとの大きな見出し。担当の段は出ず、写真カードのコースで仮押さえする', async () => {
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held({ courseId: 'season', courseName: '季節のコース' }) });
    open();
    expect(await screen.findByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
    expect(stepLabels()).toEqual(['1 人数・日時', '2 コース', '3 確認']);
    expect(currentStep()).toBe('1 人数・日時');
    expect(headerTitle()).toBe('見本 本店');
    // 日時の段にコースの選択は置かない（別の段へ移した）。
    expect(screen.queryByRole('button', { name: /コース：/ })).toBeNull();

    await toCourseStep();
    expect(seat.hold).not.toHaveBeenCalled();
    // URL はルーターが後から反映する（段の表示より遅れて届く）ので、届くまで待って確かめる。
    await waitFor(() => expect(urlStep()).toBe('course'));
    expect(currentStep()).toBe('2 コース');
    expect(headerTitle()).toBe('見本 本店');
    const seatOnly = screen.getByRole('button', { name: /席のみ/ });
    expect(seatOnly.getAttribute('aria-pressed')).toBe('true');
    expect(seatOnly.querySelector('img')).toBeNull();
    // 席のみの長さは空きの実際の長さ（150分）。120分と決め打ちしない。
    expect(seatOnly.textContent).toContain(`${SEAT_ONLY_MINUTES}分`);
    expect(seatOnly.textContent).not.toContain('120分');
    const season = screen.getByRole('button', { name: /季節のコース/ });
    expect(season.querySelector('img')?.getAttribute('src')).toBe('https://media.example/course-season.jpg');
    expect(season.textContent).toContain('120分');
    expect(season.textContent).toContain('8,800円（税込・1名）');
    expect(screen.getByRole('button', { name: /ゆったりコース/ }).querySelector('img')).toBeNull();
    expect(screen.queryByRole('heading', { name: '担当を選んでください' })).toBeNull();

    fireEvent.click(season);
    await waitFor(() => expect(seat.availability).toHaveBeenCalledWith('st', '2026-10-07', 2, 'season'));
    expect(screen.getByRole('button', { name: /季節のコース/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    expect(seat.hold).toHaveBeenCalledWith(expect.objectContaining({ storeId: 'st', startsAt: '2026-10-07T10:00:00.000Z', guestCount: 2, courseId: 'season' }));
    expect(await screen.findByText('合計：17,600円（税込・2名）')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '内容を確かめてください' })).toBeTruthy();
    await waitFor(() => expect(urlStep()).toBe('confirm'));
    expect(currentStep()).toBe('3 確認');
    expect(headerTitle()).toBe('見本 本店');
    expect(stepLabels()).not.toContain('担当');
  });

  it('コースを替えて同じ時刻が満席になったら進めず、日時を選び直す道を出す。戻ると時刻を選び直せる', async () => {
    open();
    await toCourseStep();
    fireEvent.click(screen.getByRole('button', { name: /ゆったりコース/ }));
    expect(await screen.findByText(/このコースでは10\/7（水）19:00が空いていません/)).toBeTruthy();
    // 時刻は同じでも空きが無いので、次へ（仮押さえ）は出さない。
    expect(screen.queryByRole('button', { name: 'このコースで進む' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '日時を選び直す' }));
    expect(await screen.findByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
    expect(currentStep()).toBe('1 人数・日時');
    expect(screen.queryByRole('radio', { name: /19:00/ })).toBeNull();
    expect(screen.getByRole('radio', { name: '18:00 空きあり' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('時刻を選んでください')).toBeTruthy();
    expect(seat.hold).not.toHaveBeenCalled();
    // 選んだコースは残り、空いている時刻なら進める。
    await toCourseStep('18:00 空きあり');
    expect(screen.getByRole('button', { name: /ゆったりコース/ }).getAttribute('aria-pressed')).toBe('true');
    await nextEnabled();
  });

  it('コースの段の × は日時の段へ戻り、選んだ時刻とコースを保つ', async () => {
    open();
    await toCourseStep();
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    await nextEnabled();
    fireEvent.click(screen.getByRole('button', { name: '日時の段に戻る' }));
    expect(await screen.findByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '19:00 空きあり' }).getAttribute('aria-checked')).toBe('true');
    // 最初の段の × は今までどおり LIFF を閉じる。
    expect(screen.getByRole('button', { name: '閉じる' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    expect((await screen.findByRole('button', { name: /季節のコース/ })).getAttribute('aria-pressed')).toBe('true');
    expect(seat.hold).not.toHaveBeenCalled();
  });

  it('コースの読み直しの途中で × を押して日時へ戻っても、後で同じ時刻が空いていれば選択を保つ', async () => {
    let release: () => void = () => {};
    open();
    await toCourseStep();
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount, courseId) => {
      if (courseId === 'season' && date === '2026-10-07') await new Promise<void>((resolve) => { release = resolve; });
      return { success: true, data: { storeId: 'st', date, guestCount, slots: slots(date, courseId ?? null), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } };
    });
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    expect(await screen.findByText('空きを確かめています…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '日時の段に戻る' }));
    await screen.findByRole('heading', { name: '何名さまですか？' });
    await act(async () => { release(); });
    expect((await screen.findByRole('radio', { name: '19:00 空きあり' })).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', false);
  });

  it('コースを替えても同じ時刻が空いていれば時刻を保ち、読み直しの間は進めない', async () => {
    let release!: () => void;
    open();
    await toCourseStep();
    vi.mocked(seat.availability).mockImplementationOnce(async (_store, date, guestCount, courseId) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { success: true, data: { storeId: 'st', date, guestCount, slots: slots(date, courseId ?? null), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } };
    });
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    expect((await screen.findByRole('button', { name: 'このコースで進む' })).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('空きを確かめています…')).toBeTruthy();
    await act(async () => { release(); });
    await nextEnabled();
    expect(screen.queryByText(/空いていません/)).toBeNull();
  });

  it('仮押さえの届いたか分からない失敗は同じ受付番号で再送し、コースを替えたら新しい番号にする', async () => {
    vi.mocked(seat.hold)
      .mockRejectedValueOnce(err(500, 'booking_failed'))
      .mockRejectedValueOnce(err(500, 'booking_failed'))
      .mockResolvedValueOnce({ success: true, data: held({ courseId: 'season' }) });
    open();
    await toCourseStep();
    fireEvent.click(screen.getByRole('button', { name: 'このコースで進む' }));
    await screen.findByText(/送信できませんでした/);
    fireEvent.click(screen.getByRole('button', { name: 'このコースで進む' }));
    await waitFor(() => expect(seat.hold).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(seat.hold).mock.calls.map((call) => call[0]);
    expect(first).toMatchObject({ courseId: null, startsAt: '2026-10-07T10:00:00.000Z' });
    expect(second!.requestId).toBe(first!.requestId);
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    const third = vi.mocked(seat.hold).mock.calls[2]![0];
    expect(third).toMatchObject({ courseId: 'season', startsAt: first!.startsAt });
    expect(third.requestId).not.toBe(first!.requestId);
  });

  it('コースの段で仮押さえが埋まっていたら理由を出し、日時を選び直す道だけにする', async () => {
    vi.mocked(seat.hold).mockRejectedValueOnce(err(409, 'slot_conflict'));
    open();
    await toCourseStep();
    fireEvent.click(screen.getByRole('button', { name: 'このコースで進む' }));
    expect(await screen.findByText('この時刻はほかの方の予約で埋まりました。ほかの時刻を選んでください。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'このコースで進む' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '日時を選び直す' }));
    expect(await screen.findByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
  });

  it('確認の × はお取りしていた席を返してからコースの段へ戻り、別のコースは新しい番号で取り直す', async () => {
    vi.mocked(seat.hold)
      .mockResolvedValueOnce({ success: true, data: held() })
      .mockResolvedValueOnce({ success: true, data: held({ id: 'hold-2', courseId: 'season' }) });
    open();
    await toCourseStep();
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    fireEvent.click(screen.getByRole('button', { name: 'コースの段に戻る' }));
    expect(await screen.findByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
    expect(seat.cancel).toHaveBeenCalledWith('hold-1', 3);
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    const calls = vi.mocked(seat.hold).mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ courseId: 'season' });
    expect(calls[1]!.requestId).not.toBe(calls[0]!.requestId);
    expect(vi.mocked(seat.cancel).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(seat.hold).mock.invocationCallOrder[1]!);
  });

  it('確認から戻るときは、席を返し終わってから空きを読み直す（自分の席を満席と見せない）', async () => {
    let finishCancel!: () => void;
    vi.mocked(seat.cancel).mockImplementationOnce(() => new Promise((resolve) => { finishCancel = () => resolve({ success: true, data: held({ status: 'cancelled' }) }); }));
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
    open();
    await toCourseStep();
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    const before = vi.mocked(seat.availability).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'コースの段に戻る' }));
    await screen.findByRole('heading', { name: 'コースを選んでください' });
    await act(async () => { await Promise.resolve(); });
    expect(seat.cancel).toHaveBeenCalledWith('hold-1', 3);
    expect(vi.mocked(seat.availability).mock.calls.length).toBe(before);
    await act(async () => { finishCancel(); });
    await waitFor(() => expect(vi.mocked(seat.availability).mock.calls.length).toBe(before + 1));
  });

  describe('席を返し終わる前の空き（自分の席が埋めている間は満席に見える）', () => {
    const HELD = '2026-10-07T10:00:00.000Z';
    let holding = false;
    let finishCancel: () => void = () => {};
    beforeEach(() => {
      holding = false;
      vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount, courseId) => ({
        success: true,
        data: { storeId: 'st', date, guestCount, cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60,
          slots: slots(date, courseId ?? null).map((s) => (holding && s.startsAt === HELD ? { ...s, available: false, remainingTables: 0 } : s)) },
      }));
      vi.mocked(seat.hold).mockImplementation(async (body) => { holding = true; return { success: true, data: held({ courseId: body.courseId ?? null }) }; });
      vi.mocked(seat.cancel).mockImplementation(() => new Promise((resolve) => {
        finishCancel = () => { holding = false; resolve({ success: true, data: held({ status: 'cancelled' }) }); };
      }));
    });
    async function heldAndConfirm() {
      open();
      await toCourseStep();
      fireEvent.click(await nextEnabled());
      await screen.findByText('ご予約の内容');
    }

    it.each([
      ['確認の ×', async () => { fireEvent.click(screen.getByRole('button', { name: 'コースの段に戻る' })); }],
      ['端末の戻る', async () => { await act(async () => { go(-1); }); }],
    ])('%s の後、返し終わる前にコースを替えても満席と決めず、返し終わってから今のコースで読み直して進める', async (_label, leave) => {
      await heldAndConfirm();
      await leave();
      await screen.findByRole('heading', { name: 'コースを選んでください' });
      fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByText(/空いていません/)).toBeNull();
      expect(screen.queryByRole('button', { name: '日時を選び直す' })).toBeNull();
      expect(screen.getByRole('button', { name: 'このコースで進む' })).toHaveProperty('disabled', true);
      await act(async () => { finishCancel(); });
      await nextEnabled();
      expect(screen.queryByText(/空いていません/)).toBeNull();
      const lastForDay = vi.mocked(seat.availability).mock.calls.filter((call) => call[1] === '2026-10-07').at(-1)!;
      expect(lastForDay[3]).toBe('season');
      expect(vi.mocked(seat.cancel).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(seat.availability).mock.invocationCallOrder.at(-1)!);
    });

    it('端末の戻るで席を返したら、返し終わってから今のコース・日・人数で空きを読み直す', async () => {
      await heldAndConfirm();
      const before = vi.mocked(seat.availability).mock.calls.length;
      await act(async () => { go(-1); });
      await screen.findByRole('heading', { name: 'コースを選んでください' });
      await act(async () => { await Promise.resolve(); });
      expect(vi.mocked(seat.availability).mock.calls.length).toBe(before);
      await act(async () => { finishCancel(); });
      await waitFor(() => expect(vi.mocked(seat.availability).mock.calls.length).toBeGreaterThan(before));
      expect(vi.mocked(seat.availability).mock.calls.at(-1)).toEqual(['st', '2026-10-07', 2, null]);
      await nextEnabled();
    });

    it('返している間に人数を替えたら、前の人数の読み直しは捨てて今の人数だけで読む', async () => {
      await heldAndConfirm();
      fireEvent.click(screen.getByRole('button', { name: 'コースの段に戻る' }));
      await screen.findByRole('heading', { name: 'コースを選んでください' });
      fireEvent.click(screen.getByRole('button', { name: '日時の段に戻る' }));
      await screen.findByRole('heading', { name: '何名さまですか？' });
      fireEvent.click(screen.getByRole('button', { name: '人数を増やす' }));
      const before = vi.mocked(seat.availability).mock.calls.length;
      await act(async () => { finishCancel(); });
      await waitFor(() => expect(screen.getByRole('radio', { name: '19:00 空きあり' })).toBeTruthy());
      const after = vi.mocked(seat.availability).mock.calls.slice(before);
      expect(after.length).toBeGreaterThan(0);
      expect(after.every((call) => call[2] === 3)).toBe(true);
      expect(screen.getByText('3名')).toBeTruthy();
    });
  });

  it('端末の戻るで確認を離れても仮押さえを返し、返し終わるまで次の仮押さえを送らない。進むで空の確認は開かない', async () => {
    let finishCancel!: () => void;
    vi.mocked(seat.cancel).mockImplementationOnce(() => new Promise((resolve) => { finishCancel = () => resolve({ success: true, data: held({ status: 'cancelled' }) }); }));
    vi.mocked(seat.hold)
      .mockResolvedValueOnce({ success: true, data: held() })
      .mockResolvedValueOnce({ success: true, data: held({ id: 'hold-2', courseId: 'season' }) });
    open();
    await toCourseStep();
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    await act(async () => { go(-1); });
    expect(await screen.findByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
    expect(seat.cancel).toHaveBeenCalledWith('hold-1', 3);
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    await act(async () => { await Promise.resolve(); });
    // 前の席を返し終わるまで空きを決めないので、次へは押せず、新しい仮押さえも送らない（自分の席と取り合わない）。
    const waiting = screen.getByRole('button', { name: 'このコースで進む' });
    expect(waiting).toHaveProperty('disabled', true);
    fireEvent.click(waiting);
    expect(seat.hold).toHaveBeenCalledTimes(1);
    await act(async () => { finishCancel(); });
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    expect(seat.hold).toHaveBeenCalledTimes(2);
    expect(vi.mocked(seat.hold).mock.calls[1]![0]).toMatchObject({ courseId: 'season' });
    expect(vi.mocked(seat.cancel).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(seat.hold).mock.invocationCallOrder[1]!);
  });

  it('端末の進むで、席を返した後の確認の段は開かずコースの段に留める', async () => {
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
    open();
    await toCourseStep();
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    await act(async () => { go(-1); });
    await screen.findByRole('heading', { name: 'コースを選んでください' });
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledTimes(1));
    await act(async () => { go(1); });
    expect(await screen.findByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '予約を確定する' })).toBeNull();
    expect(seat.confirm).not.toHaveBeenCalled();
  });

  it('コースの段からメニューを見て戻ると、選んだコース・人数・時刻・スクロール位置・焦点が戻る', async () => {
    vi.mocked(seat.menu).mockResolvedValue({ storeId: 'st', storeName: '見本 本店', items: [], bookingUrl: 'https://liff.line.me/demo/?page=restaurant&token=tok' });
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held({ guestCount: 3, courseId: 'season' }) });
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    open();
    fireEvent.click(await screen.findByRole('button', { name: '人数を増やす' }));
    await toCourseStep();
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    await nextEnabled();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 240 });
    fireEvent.click(screen.getByRole('button', { name: 'メニューを見る' }));
    expect(await screen.findByText('メニューは準備中です')).toBeTruthy();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    fireEvent.click(screen.getByRole('button', { name: '予約に戻る' }));
    expect(await screen.findByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 240);
    expect(currentStep()).toBe('2 コース');
    expect(screen.getByRole('button', { name: /季節のコース/ }).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'メニューを見る' }));
    fireEvent.click(await nextEnabled());
    await screen.findByText('ご予約の内容');
    expect(seat.hold).toHaveBeenCalledWith(expect.objectContaining({ guestCount: 3, startsAt: '2026-10-07T10:00:00.000Z', courseId: 'season' }));
  });

  it('承認案のカード：席のみと写真の無いコースは「写真なし」の箱、読めない写真も同じ箱に替わり、時間と金額は1行で出す', async () => {
    open();
    await toCourseStep();
    const seatOnly = screen.getByRole('button', { name: /^席のみ/ });
    expect(seatOnly.querySelector('[data-choice-media]')?.textContent).toBe('写真なし');
    expect(seatOnly.querySelector('[data-choice-meta]')?.textContent).toBe(`${SEAT_ONLY_MINUTES}分`);
    expect(screen.getByRole('button', { name: /^ゆったりコース/ }).querySelector('[data-choice-media]')?.textContent).toBe('写真なし');
    const season = screen.getByRole('button', { name: /^季節のコース/ });
    expect(season.querySelector('[data-choice-meta]')?.textContent).toBe('120分・8,800円（税込・1名）');
    expect(season.querySelector('[data-choice-name]')?.getAttribute('title')).toBe('季節のコース');
    fireEvent.error(season.querySelector('img')!);
    const failed = screen.getByRole('button', { name: /^季節のコース/ });
    expect(failed.querySelector('img')).toBeNull();
    expect(failed.querySelector('[data-choice-media]')?.textContent).toBe('写真なし');
    expect(failed.querySelectorAll('[data-choice-indicator]')).toHaveLength(1);
  });

  it('写真を読めないコースは壊れた枠を残さず、写真なしの形で選べる（時刻も保つ）', async () => {
    open();
    await toCourseStep();
    const photo = screen.getByRole('button', { name: /季節のコース/ }).querySelector('img')!;
    fireEvent.error(photo);
    expect(screen.getByRole('button', { name: /季節のコース/ }).querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /季節のコース/ }).getAttribute('aria-pressed')).toBe('true'));
    await nextEnabled();
  });

  it.each(['course', 'confirm'])('再読込で手順の URL が %s でも、入力が無いので最初の段から始める', async (step) => {
    open(`/restaurant/reserve/tok?step=${step}&guestCount=2`);
    expect(await screen.findByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
    expect(currentStep()).toBe('1 人数・日時');
    await waitFor(() => expect(urlStep()).toBe('pick'));
    expect(screen.queryByRole('heading', { name: 'コースを選んでください' })).toBeNull();
    expect(screen.queryByRole('button', { name: '予約を確定する' })).toBeNull();
    expect(seat.hold).not.toHaveBeenCalled();
  });

  it('公開コースが無い店はコースの段を出さず、人数・日時 → 確認 の2段で仮押さえする', async () => {
    vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
    vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held() });
    open();
    expect(await screen.findByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
    expect(stepLabels()).toEqual(['1 人数・日時', '2 確認']);
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    expect(seat.hold).toHaveBeenCalledWith(expect.objectContaining({ courseId: null }));
    expect(currentStep()).toBe('2 確認');
    expect(headerTitle()).toBe('見本 本店');
  });

  describe('日時・人数を変えている間の端末の戻る・進む', () => {
    const original = () => held({ id: 'booking-1', startsAt: '2026-10-07T10:00:00.000Z', endsAt: '2026-10-07T12:00:00.000Z', status: 'confirmed', version: 9, holdExpiresAt: null, courseId: null });
    async function toChangeConfirm() {
      vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [original()] });
      vi.mocked(seat.reschedule).mockResolvedValue({ success: true, data: { ...original(), version: 10 } });
      open('/restaurant/reserve/tok?view=mine&guestCount=2');
      fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変更する' }));
      await toCourseStep();
      fireEvent.click(await nextEnabled());
      await screen.findByRole('heading', { name: 'この内容に変更します' });
    }

    it('確認から時刻を選び直し、人数を替えて端末の戻るで確認へ戻っても、空の確認や「この内容に変更する」を出さない', async () => {
      await toChangeConfirm();
      fireEvent.click(screen.getByRole('button', { name: /時刻を選び直す/ }));
      await screen.findByRole('heading', { name: '何名さまですか？' });
      fireEvent.click(screen.getByRole('button', { name: '人数を増やす' }));
      await act(async () => { go(-1); });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'この内容に変更する' })).toBeNull());
      expect(screen.queryByRole('heading', { name: 'この内容に変更します' })).toBeNull();
      expect(screen.getByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
      expect(seat.reschedule).not.toHaveBeenCalled();
    });

    it('端末の戻るでコースの段へ戻り、時刻が空かないコースに替えてから端末の進むで確認を開いても通さない', async () => {
      await toChangeConfirm();
      await act(async () => { go(-1); });
      await screen.findByRole('heading', { name: 'コースを選んでください' });
      fireEvent.click(screen.getByRole('button', { name: /ゆったりコース/ }));
      await screen.findByText(/このコースでは.*19:00が空いていません/);
      await act(async () => { go(1); });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'この内容に変更する' })).toBeNull());
      expect(screen.getByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '日時を選び直す' })).toBeTruthy();
      expect(seat.reschedule).not.toHaveBeenCalled();
    });
  });

  describe('URL の反映が遅れて届く間（ルーターは段の表示の後に URL を反映する）', () => {
    it('新規の仮押さえの後は、URL が遅れていても確認の段のまま。遅れて届く古い URL で段を戻さず、席も返さない', async () => {
      vi.mocked(seat.hold).mockResolvedValue({ success: true, data: held({ courseId: 'season', courseName: '季節のコース' }) });
      const lag = openWithUrlLag();
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      lag.hold();
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByRole('heading', { name: 'コースを選んでください' });
      fireEvent.click(screen.getByRole('button', { name: /季節のコース/ }));
      fireEvent.click(await nextEnabled());
      expect(await screen.findByRole('heading', { name: '内容を確かめてください' })).toBeTruthy();
      // 画面は確認の段、URL はまだ届いていない。関門は確認をコースの段へ置き換えていない（REPLACE が無い）。
      expect(urlStep()).toBeNull();
      expect(lag.navigations).toEqual(['PUSH ?guestCount=2&step=course', 'PUSH ?guestCount=2&step=confirm']);
      const backToCourse = watchText('コースを選んでください');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(screen.getByRole('heading', { name: '内容を確かめてください' })).toBeTruthy();
      // 先に届くのはコースの段の URL（今の段より古い）。これで段を戻さない。
      await lag.releaseOne();
      expect(urlStep()).toBe('course');
      expect(screen.getByRole('heading', { name: '内容を確かめてください' })).toBeTruthy();
      await lag.release();
      await waitFor(() => expect(urlStep()).toBe('confirm'));
      expect(currentStep()).toBe('3 確認');
      expect(screen.getByRole('button', { name: '予約を確定する' })).toBeTruthy();
      expect(backToCourse.seen()).toBe(false);
      backToCourse.stop();
      expect(seat.hold).toHaveBeenCalledTimes(1);
      expect(seat.cancel).not.toHaveBeenCalled();
      expect(lag.navigations).toEqual(['PUSH ?guestCount=2&step=course', 'PUSH ?guestCount=2&step=confirm']);
    });

    it('日時・人数を変えている間は、URL が遅れて届いても空いていない時刻の確認を一度も出さず、コースの段へ置き換える', async () => {
      const original = held({ id: 'booking-1', startsAt: '2026-10-07T10:00:00.000Z', endsAt: '2026-10-07T12:00:00.000Z', status: 'confirmed', version: 9, holdExpiresAt: null, courseId: null });
      vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [original] });
      const lag = openWithUrlLag('/restaurant/reserve/tok?view=mine&guestCount=2');
      fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変更する' }));
      await toCourseStep();
      fireEvent.click(await nextEnabled());
      await screen.findByRole('heading', { name: 'この内容に変更します' });
      await act(async () => { go(-1); });
      await screen.findByRole('heading', { name: 'コースを選んでください' });
      fireEvent.click(screen.getByRole('button', { name: /ゆったりコース/ }));
      await screen.findByText(/このコースでは.*19:00が空いていません/);
      const changeButton = watchText('この内容に変更する');
      const changeHeading = watchText('この内容に変更します');
      lag.hold();
      await act(async () => { go(1); });
      // 進むの URL はまだ届いていないので、段はコースのまま。
      expect(screen.getByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
      // 進むの URL（確認）が届くと、関門がコースの段へ置き換える。置き換えの URL はまだ届かず、URL は確認のまま。
      await lag.releaseOne();
      expect(urlStep()).toBe('confirm');
      expect(screen.getByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
      expect(lag.navigations.at(-2)).toMatch(/^POP .*step=confirm/);
      expect(lag.navigations.at(-1)).toMatch(/^REPLACE .*step=course/);
      await lag.release();
      await waitFor(() => expect(urlStep()).toBe('course'));
      expect(screen.getByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '日時を選び直す' })).toBeTruthy();
      expect(changeButton.seen()).toBe(false);
      expect(changeHeading.seen()).toBe(false);
      changeButton.stop();
      changeHeading.stop();
      expect(seat.reschedule).not.toHaveBeenCalled();
    });
  });

  it('日時・人数を変更するときもコースの段を通り、仮押さえなしで同じ予約と版・選択中のコースを送る', async () => {
    const original = held({ id: 'booking-1', startsAt: '2026-10-08T10:00:00.000Z', endsAt: '2026-10-08T12:00:00.000Z', status: 'confirmed', version: 9, holdExpiresAt: null, courseId: 'season', courseName: '季節のコース' });
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [original] });
    vi.mocked(seat.reschedule).mockResolvedValue({ success: true, data: { ...original, version: 10, courseId: null } });
    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変更する' }));
    await toCourseStep();
    expect(screen.getByRole('button', { name: /季節のコース/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /席のみ/ }));
    fireEvent.click(await nextEnabled());
    await screen.findByRole('heading', { name: 'この内容に変更します' });
    expect(seat.hold).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'この内容に変更する' }));
    await screen.findByText('ご予約を変更しました');
    expect(seat.reschedule).toHaveBeenCalledWith('booking-1', { expectedVersion: 9, startsAt: '2026-10-08T10:00:00.000Z', guestCount: 2, courseId: null });
  });
});
