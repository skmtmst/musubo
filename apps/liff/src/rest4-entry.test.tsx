// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrowserRouter } from 'react-router-dom';

const sdk = vi.hoisted(() => ({
  init: vi.fn(async () => {}), isLoggedIn: () => true, login: vi.fn(), logout: vi.fn(),
  getProfile: async () => ({ userId: 'fixture', displayName: '予約の本人' }),
  getIDToken: () => 'fixture-token', getAccessToken: () => 'fixture-access',
  getDecodedIDToken: () => ({ exp: 4102444800 }), getFriendship: async () => ({ friendFlag: true }),
  isInClient: () => true, closeWindow: vi.fn(),
}));
vi.mock('@line/liff', () => ({ default: sdk }));
const writes: Array<{ path: string; body: Record<string, unknown>; headers: Headers }> = [];
let workerSdk: typeof sdk;
let formBookingFailure: ((body: Record<string, unknown>) => Response) | null = null;
let secondSeat: null | { storeId: string; first: boolean } = null;
let failHold = true, failConfirm = true, failFormBooking = true, peopleForm = false, dynamicCourse = false, failCourseSubmit = false, courseGone = false, allergyForm = false, thanksUrl = false;
let mineRows: (submitted: Record<string, unknown> | undefined) => unknown[] = () => [];
const startsAt = '2026-10-12T09:00:00.000Z';
const booking = (status = 'pending') => ({ id: 'r1', storeId: 'st', startsAt, endsAt: '2026-10-12T10:30:00.000Z', guestCount: 2, status, version: status === 'pending' ? 1 : 2, holdExpiresAt: status === 'pending' ? '2026-10-12T00:10:00Z' : null, seatType: 'table', note: null, customerPhone: null, courseId: 'c90', courseName: '夕食コース' });
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const layout = { version: 2, header: [], sections: [{ id: 's', name: '来店', blocks: [{ id: 'b', kind: 'input', type: 'booking', name: '予約', label: '来店の予約', required: true, booking: { kind: 'seats', storeId: 'st', menuId: '', courseId: 'c90', daysAhead: 14 } }] }], options: { confirmDialog: { enabled: false } } };

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-12T00:00:00Z'));
  writes.length = 0; formBookingFailure = null; failHold = failConfirm = failFormBooking = true; peopleForm = dynamicCourse = failCourseSubmit = courseGone = allergyForm = thanksUrl = false; mineRows = () => []; secondSeat = null;
  sdk.closeWindow.mockClear();
  // 確定の結果が分からなかった時の控えは端末に残るので、試験ごとに空にする。
  window.localStorage.clear();
  workerSdk = { ...sdk, getProfile: async () => ({ userId: 'fixture', displayName: 'Workerの本人' }), closeWindow: vi.fn() };
  document.body.innerHTML = '<div id="app"></div>'; vi.stubGlobal('liff', workerSdk);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options: RequestInit = {}) => {
    const url = new URL(String(input), window.location.origin), path = url.pathname;
    if (options.method && options.method !== 'GET') writes.push({ path, body: JSON.parse(String(options.body ?? '{}')), headers: new Headers(options.headers) });
    if (path === '/api/liff/config') return reply({ success: true, data: { accountName: '予約店' } });
    if (path === '/api/liff/link') return reply({ success: true, data: { userId: 'friend-fixture' } });
    if (path === '/api/liff/customer-look') return reply({ success: true, data: { settings: { liff_theme: 'night', shop_primary_color: '#885522' }, version: 1 } });
    if (path === '/api/liff/booking/settings') return reply({ liff_theme: 'night', shop_primary_color: '#885522' });
    if (path === '/api/liff/restaurant/link/tok') return reply({ success: true, data: { id: 'st', name: '予約店', timezone: 'Asia/Tokyo' } });
    if (path === '/api/liff/restaurant/courses') return reply({ success: true, timezone: 'Asia/Tokyo', data: courseGone ? [] : [{ id: 'c90', name: '夕食コース', durationMinutes: 90, price: 3000, allergens: [] }] });
    if(path==='/api/liff/restaurant/availability/week')return reply({success:true,data:(url.searchParams.get('dates')??'').split(',').map(date=>({storeId:'st',date,guestCount:2,slots:[{startsAt:new Date(`${date}T18:00:00+09:00`).toISOString(),endsAt:new Date(`${date}T19:30:00+09:00`).toISOString(),available:true,remainingTables:2,seatTypes:['table']}],cancelDeadlineMinutesBefore:0,cutoffMinutesBefore:0}))});
    if (path === '/api/liff/restaurant/availability') {
      const date = url.searchParams.get('date')!;
      return reply({ success: true, data: { storeId: 'st', date, guestCount: 2, slots: [{ startsAt: new Date(`${date}T18:00:00+09:00`).toISOString(), endsAt: new Date(`${date}T19:30:00+09:00`).toISOString(), available: true, remainingTables: 2, seatTypes: ['table'] }], cancelDeadlineMinutesBefore: 0, cutoffMinutesBefore: 0 } });
    }
    if (path === '/api/liff/restaurant/holds') return failHold ? reply({ error: 'booking_failed' }, 500) : reply({ success: true, data: booking() }, 201);
    // 確定が 500 の時はその予約を1件だけ読み直す。お店はまだ仮押さえ（holdState: held）と答える。
    if (path === '/api/liff/restaurant/reservations' && !options.method && url.searchParams.get('id') === 'r1') return reply({ success: true, data: [{ ...booking(), holdState: 'held' }] });
    if (path === '/api/liff/restaurant/reservations/r1/confirm') return failConfirm ? reply({ error: 'booking_failed' }, 500) : reply({ success: true, data: booking('confirmed') });
    if (path === '/api/forms/f') {
      const formLayout = structuredClone(layout);
      if (dynamicCourse) { delete (formLayout.sections[0].blocks[0].booking as {courseId?:string}).courseId; formLayout.sections[0].blocks.push({id:'name',kind:'input',type:'text',name:'お名前',label:'お名前',required:true} as never); }
      if (peopleForm) Object.assign(formLayout.sections[0].blocks[0].booking, { kind: 'people', menuId: 'm1', staffId: 's1' });
      if (thanksUrl) Object.assign(formLayout.options, { thanksUrl: 'https://example.com/thanks' });
      if (secondSeat) { const seat2 = { id: 'b2', kind: 'input', type: 'booking', name: '予約2', label: '2軒目の予約', required: true, booking: { kind: 'seats', storeId: secondSeat.storeId, menuId: '', courseId: 'c90', daysAhead: 14 } }; if (secondSeat.first) formLayout.sections[0].blocks.unshift(seat2 as never); else formLayout.sections[0].blocks.push(seat2 as never); }
      if (allergyForm) formLayout.sections[0].blocks.push({ id: 'al', kind: 'input', type: 'text', name: 'アレルギー', label: '食べ物のアレルギー', fixedField: 'allergy' } as never);
      return reply({ success: true, data: { id: 'f', name: '来店フォーム', fields: [], layout: formLayout, isActive: true } });
    }
    if (path === '/api/forms/f/opened') return reply({ success: true });
    if (path === '/api/forms/f/submit') { if (failCourseSubmit) { failCourseSubmit=false; courseGone=true; return reply({success:false,code:'restaurant_course_unavailable'},409); } return reply({ success: true, data: { complete: true } }); }
    if (path === '/api/liff/restaurant/form-booking' && formBookingFailure) return formBookingFailure(JSON.parse(String(options.body ?? '{}')));
    if (path === '/api/liff/restaurant/reservations') return reply({ success: true, data: mineRows([...writes].reverse().find(w => w.path.endsWith('/submit'))?.body.data as Record<string, unknown> | undefined) });
    if (path === '/api/liff/restaurant/form-booking') return failFormBooking ? reply({ error: 'slot_conflict' }, 409) : reply({ success: true, data: booking('confirmed') });
    if (path === '/api/liff/booking/menus') return reply({ menus: [{ id: 'm1', name: '個別相談', duration_minutes: 90 }] });
    if (path === '/api/liff/booking/availability') return reply({ by_staff: [{ staff_id: 's1', display_name: '担当', slots: [{ date: '2026-10-12', start: '18:00', end: '19:30', startUtc: startsAt, remaining: 1 }] }] });
    if (path === '/api/liff/booking/requests') return failFormBooking ? reply({ error: 'request_failed' }, 500) : reply({ booking_id: 'p1', status: 'requested' });
    throw new Error(`Unexpected request: ${path}`);
  }));
});

/** アレルギーの窓は押した後に読むので、選ぶ欄が出るまで待ってから窓を返す。 */
async function allergySheet() {
  await screen.findByRole('group', { name: 'アレルギー' });
  return screen.getByRole('dialog', { name: 'アレルギー' });
}

afterEach(async () => {
  const { unmountRestaurant } = await import('./restaurant-entry.js');
  await act(async () => { unmountRestaurant(); }); cleanup(); vi.unstubAllGlobals(); vi.useRealTimers();
});
async function open(entry: 'apps' | 'worker', query: string) {
  window.history.replaceState({}, '', `/?liffId=fixture&${query}`);
  if (entry === 'worker') await act(async () => { await import('../../worker/src/client/main.js'); });
  else {
    const { initLiff } = await import('./lib/liff-auth.js'); await initLiff();
    const { default: App } = await import('./app.js'); render(<BrowserRouter><App /></BrowserRouter>);
  }
  if (query.includes('page=form') && !peopleForm) {
    const counts = await screen.findAllByRole('spinbutton');
    for (const count of counts) fireEvent.change(count, { target: { value: '2' } });
  }
}
for (const entry of ['apps', 'worker'] as const) {
  it(`${entry}の実入口は 人数・日時 → コース → 確認 の段で進み、担当を選ぶ段を出さない`, async () => {
    failHold = false;
    await open(entry, 'page=restaurant&token=tok&guestCount=2');
    expect(await screen.findByRole('heading', { name: '何名さまですか？' })).toBeTruthy();
    const labels = () => [...document.querySelectorAll('[aria-label="予約の手順"] li')].map(li => li.textContent!.replace(/\s+/g, ' ').trim());
    expect(labels()).toEqual(['1 人数・日時', '2 コース', '3 確認']);
    fireEvent.click(await screen.findByRole('radio', { name: /18:00 (空きあり|残りわずか)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    expect(await screen.findByRole('heading', { name: 'コースを選んでください' })).toBeTruthy();
    expect(writes.filter(w => w.path.endsWith('/holds'))).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /夕食コース/ }));
    const next = await screen.findByRole('button', { name: 'このコースで進む' });
    await waitFor(() => expect(next).toHaveProperty('disabled', false));
    fireEvent.click(next);
    await screen.findByText('ご予約の内容');
    expect(writes.filter(w => w.path.endsWith('/holds'))[0]!.body).toMatchObject({ courseId: 'c90', guestCount: 2 });
    expect(labels()).toEqual(['1 人数・日時', '2 コース', '3 確認']);
    expect(screen.queryByRole('heading', { name: '担当を選んでください' })).toBeNull();
    expect(labels().some(label => label.includes('担当'))).toBe(false);
    expect(document.querySelector('[data-liff-theme="night"]')).toBeTruthy();
  });
  it(`${entry}の実入口からコース・仮押さえ失敗・同じ操作の再送・確定まで届く`, async () => {
    await open(entry, 'page=restaurant&token=tok&guestCount=2');
    fireEvent.click(await screen.findByRole('radio', { name: /18:00 (空きあり|残りわずか)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: /夕食コース/ }));
    const next = await screen.findByRole('button', { name: 'このコースで進む' });
    await waitFor(() => expect(next).toHaveProperty('disabled', false));
    fireEvent.click(next);
    await screen.findByText(/送信できませんでした/);
    failHold = false; fireEvent.click(screen.getByRole('button', { name: 'このコースで進む' }));
    await screen.findByText('ご予約の内容');
    const profileName = entry === 'worker' ? 'Workerの本人' : '予約の本人';
    expect(screen.getByRole('textbox', { name: /お名前/ })).toHaveProperty('value', profileName);
    expect(screen.getByRole('textbox', { name: /お名前/ })).toHaveProperty('required', true);
    const calls = writes.filter(w => w.path.endsWith('/holds'));
    expect(calls).toHaveLength(2); expect(calls[0].body).toEqual(calls[1].body);
    expect(calls[0].body).toMatchObject({ courseId: 'c90', guestCount: 2 });
    expect(calls[0].body).not.toHaveProperty('tableId');
    expect(calls[0].headers.get('Authorization')).toBe('Bearer fixture-token');
    expect(document.querySelector('[data-liff-theme="night"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText(/送信できませんでした/);
    failConfirm = false; fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    const confirms = writes.filter(w => w.path.endsWith('/confirm'));
    expect(confirms).toHaveLength(2); expect(confirms[0].body).toEqual(confirms[1].body);
    expect(confirms[0].body).toMatchObject({ customerName: profileName, expectedFormVersion: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'LINEに戻る' }));
    expect((entry === 'worker' ? workerSdk : sdk).closeWindow).toHaveBeenCalledOnce();
  });
  it(`${entry}のフォーム入口から回答保存後に席予約し、席の失敗だけ同じキーで再試行`, async () => {
    await open(entry, 'page=form&id=f');
    fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
    fireEvent.click(screen.getByRole('button', { name: '送信する' }));
    await screen.findByText('この時刻はほかの方の予約で埋まりました。日時を選び直してください。回答は保存されています。');
    failFormBooking = false; fireEvent.click(screen.getByRole('button', { name: '予約を取り直す' }));
    await screen.findByText(/次回のご予約.*が決まりました/);
    await waitFor(() => expect(writes.filter(w => w.path.endsWith('/form-booking'))).toHaveLength(2));
    const answers = writes.filter(w => w.path.endsWith('/submit'));
    expect(answers).toHaveLength(1);
    expect((answers[0].body.data as Record<string, unknown>)['予約']).toMatchObject({ kind: 'seats', storeId: 'st', courseId: 'c90' });
    const reserves = writes.filter(w => w.path.endsWith('/form-booking'));
    expect(reserves[0].body).toEqual(reserves[1].body);
    expect(reserves[0].body.submissionKey).toBe(answers[0].headers.get('Idempotency-Key'));
    expect(writes.some(w => w.path === '/api/liff/booking/requests')).toBe(false);
  });
  it(`${entry}のフォームで消えたコースを選び直し、ほかの入力を残して送る`, async () => {
    dynamicCourse=true; failCourseSubmit=true; failFormBooking=false;
    await open(entry, 'page=form&id=f');
    fireEvent.change(await screen.findByRole('textbox',{name:/お名前/}),{target:{value:'人工の名前'}});
    fireEvent.click(await screen.findByRole('radio',{name:/夕食コース/}));
    fireEvent.click(await screen.findByRole('radio',{name:'18:00'}));
    fireEvent.click(screen.getByRole('button',{name:'送信する'}));
    await screen.findByText(/メニューを選び直してください/);
    expect(screen.getByRole('textbox',{name:/お名前/})).toHaveProperty('value','人工の名前');
    await waitFor(()=>expect(screen.queryByRole('radio',{name:/夕食コース/})).toBeNull());
    fireEvent.click(screen.getByRole('radio',{name:/席のみ/}));
    fireEvent.click(await screen.findByRole('radio',{name:'18:00'}));
    fireEvent.click(screen.getByRole('button',{name:'送信する'}));
    await screen.findByText(/次回のご予約/);
    const answers=writes.filter(w=>w.path==='/api/forms/f/submit');
    expect(answers).toHaveLength(2);
    expect(answers[0].headers.get('Idempotency-Key')).not.toBe(answers[1].headers.get('Idempotency-Key'));
    expect((answers[1].body.data as Record<string,unknown>)['お名前']).toBe('人工の名前');
  });
  it(`${entry}の人の予約ブロックは既存の口で担当付き予約を作り、回答を増やさず再試行`, async () => {
    peopleForm = true;
    await open(entry, 'page=form&id=f');
    fireEvent.click(await screen.findByRole('button', { name: '18:00' }));
    fireEvent.click(screen.getByRole('button', { name: '送信する' }));
    await screen.findByText('予約の確保に失敗しました。回答は保存されています。');
    failFormBooking = false; fireEvent.click(screen.getByRole('button', { name: '予約を取り直す' }));
    await screen.findByText(/次回のご予約.*担当者の確認待ちです/);
    const answers = writes.filter(w => w.path.endsWith('/submit'));
    const reserves = writes.filter(w => w.path === '/api/liff/booking/requests');
    expect(answers).toHaveLength(1); expect(reserves).toHaveLength(2);
    expect(reserves[0].body).toEqual({ menu_id: 'm1', staff_id: 's1', starts_at: startsAt });
    expect(reserves[1].body).toEqual(reserves[0].body);
    expect(reserves[0].headers.get('Idempotency-Key')).toBe(`${answers[0].headers.get('Idempotency-Key')}:booking:b`);
    expect(reserves[1].headers.get('Idempotency-Key')).toBe(reserves[0].headers.get('Idempotency-Key'));
    expect(writes.some(w => w.path === '/api/liff/restaurant/form-booking')).toBe(false);
  });
}

/* フォーム予約の400は、何を直せばよいかを言い、同じ答えのまま取り直すボタンは出さない。 */
for (const [title, body, message] of [
  ['電話の形', { success: false, code: 'invalid_customer_details', error: '入力内容を確認してください', message: '電話番号は0から始まる10〜11桁の数字で入れてください。', fields: { customerPhone: '入力内容を確認してください' } }, '電話番号は0から始まる10〜11桁の数字で入れてください。回答を直して、もう一度送ってください。'],
  ['店の必須項目', { success: false, code: 'invalid_reservation_answers', error: '入力内容を確認してください', message: '電話番号を入れてください', fields: { customerPhone: '入力内容を確認してください' } }, '電話番号を入れてください。回答を直して、もう一度送ってください。'],
  ['名前の食い違い', { success: false, code: 'form_contact_mismatch', error: '入力内容を確認してください', fields: { customerName: '入力内容を確認してください' } }, 'お名前を入れる欄が2つ以上あり、違う内容が入っています。同じお名前にそろえて、もう一度送ってください。'],
] as const) {
  it(`フォーム予約の400（${title}）は直す所を言い、回答を直す操作だけを出す`, async () => {
    formBookingFailure = () => reply(body, 400);
    await open('apps', 'page=form&id=f');
    fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
    fireEvent.click(screen.getByRole('button', { name: '送信する' }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '予約を取り直す' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '回答を直す' }));
    expect(await screen.findByRole('button', { name: '送信する' })).toBeTruthy();
  });
}

/* 店がアレルギーを必須にしていてフォームに答えが無い時は、断って終わりにせず、終わりの画面で選んで予約できる。 */
it('フォーム予約でアレルギーの答えが要る時は、終わりの画面で選び、選んだ物を付けて予約し直す', async () => {
  let calls = 0;
  formBookingFailure = () => (++calls === 1
    ? reply({ success: false, code: 'allergy_required', error: 'allergy_required', message: '食べられない物を選んでください', allergyLabel: '食べられない物', allergyOptions: ['卵', 'そば'] }, 400)
    : reply({ success: true, data: booking('confirmed') }));
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  expect(await screen.findByText('ご予約には食べられない物の回答が必要です。選んでから予約してください。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '回答を直す' })).toBeNull();
  // 何も選ばずに押すと、欄の下に知らせて送らない
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  expect(await screen.findByText('食べられない物を選んでください')).toBeTruthy();
  expect(writes.filter(w => w.path.endsWith('/form-booking'))).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /食べられない物/ }));
  const sheet = await allergySheet();
  fireEvent.click(within(sheet).getByRole('checkbox', { name: 'そば' }));
  fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
  await waitFor(() => expect(screen.getByRole('button', { name: /食べられない物/ }).textContent).toContain('そば'));
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  await screen.findByText(/次回のご予約.*が決まりました/);
  const reserves = writes.filter(w => w.path.endsWith('/form-booking'));
  expect(reserves).toHaveLength(2);
  expect(reserves[0].body).not.toHaveProperty('allergies');
  expect(reserves[1].body).toMatchObject({ submissionKey: reserves[0].body.submissionKey, allergies: [{ kind: 'option', value: 'そば' }] });
  expect(writes.filter(w => w.path.endsWith('/submit'))).toHaveLength(1);
});

it('お店の候補を読めなかった時は既定の候補で選び、選んだ物を「そのほか」で送る', async () => {
  let calls = 0;
  formBookingFailure = () => (++calls === 1
    ? reply({ success: false, code: 'allergy_required', message: 'アレルギーを選んでください', allergyLabel: 'アレルギー', allergyOptions: [] }, 400)
    : reply({ success: true, data: booking('confirmed') }));
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await screen.findByText('ご予約にはアレルギーの回答が必要です。選んでから予約してください。');
  fireEvent.click(screen.getByRole('button', { name: /アレルギー/ }));
  const sheet = await allergySheet();
  fireEvent.click(within(sheet).getByRole('checkbox', { name: '小麦' }));
  fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  await screen.findByText(/次回のご予約/);
  expect(writes.filter(w => w.path.endsWith('/form-booking'))[1]!.body).toMatchObject({ allergies: [{ kind: 'other', value: '小麦' }] });
});

it('終わりの画面で選んだ物が断られたら、書き方・「なし」の矛盾は欄の下に、候補の変更は次から「そのほか」で送る', async () => {
  let calls = 0;
  formBookingFailure = () => {
    calls += 1;
    if (calls === 1) return reply({ success: false, code: 'allergy_required', message: 'アレルギーを選んでください', allergyLabel: 'アレルギー', allergyOptions: ['卵', 'そば'] }, 400);
    if (calls === 2) return reply({ success: false, error: 'allergy_none_with_others', code: 'allergy_none_with_others', message: 'お店に「えび」の記録があるため、「アレルギーなし」は選べません' }, 400);
    if (calls === 3) return reply({ success: false, error: 'allergy_option_unavailable', code: 'allergy_option_unavailable', message: 'お店のアレルギーの選択肢が変わりました' }, 400);
    return reply({ success: true, data: booking('confirmed') });
  };
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await screen.findByText('ご予約にはアレルギーの回答が必要です。選んでから予約してください。');
  const pick = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: /アレルギー/ }));
    const sheet = await allergySheet();
    fireEvent.click(within(sheet).getByRole('checkbox', { name }));
    fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  await pick('アレルギーなし');
  expect(screen.getByRole('button', { name: /アレルギー/ }).textContent).toContain('アレルギーなし');
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  // 矛盾の理由は欄の下に1回だけ。見出しはそのまま、候補の変更とは言わない
  expect(await screen.findAllByText('お店に「えび」の記録があるため、「アレルギーなし」は選べません')).toHaveLength(1);
  expect(screen.getByText('ご予約にはアレルギーの回答が必要です。選んでから予約してください。')).toBeTruthy();
  expect(screen.queryByText(/選択肢が変わりました/)).toBeNull();
  await pick('卵');
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  expect(await screen.findByText('お店のアレルギーの選択肢が変わりました。内容を確かめて、もう一度「この内容で予約する」を押してください')).toBeTruthy();
  // 選んだ物は残り、次は「そのほか」で送る（候補を読まずに受けられる道）
  expect(screen.getByRole('button', { name: /アレルギー/ }).textContent).toContain('卵');
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  await screen.findByText(/次回のご予約/);
  const reserves = writes.filter(w => w.path.endsWith('/form-booking'));
  expect(reserves.map(w => w.body.allergies)).toEqual([undefined, [{ kind: 'option', value: 'なし' }], [{ kind: 'option', value: '卵' }], [{ kind: 'other', value: '卵' }]]);
});

it('確定済みの予約へ違うアレルギーを送り直して断られたら、予約はできたまま、変更が届いていないことと保存済みの品目を出す', async () => {
  let calls = 0;
  formBookingFailure = () => (++calls === 1
    ? reply({ success: false, code: 'allergy_required', message: '食べられない物を選んでください', allergyLabel: '食べられない物', allergyOptions: ['卵', 'えび'] }, 400)
    : reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', savedAllergies: [{ kind: 'option', value: 'えび' }], savedAllergyNote: 'えび', booking: booking('confirmed') }, 409));
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await screen.findByText('ご予約には食べられない物の回答が必要です。選んでから予約してください。');
  fireEvent.click(screen.getByRole('button', { name: /食べられない物/ }));
  const sheet = await allergySheet();
  fireEvent.click(within(sheet).getByRole('checkbox', { name: '卵' }));
  fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  expect(await screen.findByText('ご予約はすでに受け付けています。食べられない物は前の内容（えび）のままです。変えたい時はお店へご連絡ください。')).toBeTruthy();
  expect(screen.getByText(/次回のご予約.*が決まりました/)).toBeTruthy();
  // 同じ回答での取り直しには誘導しない
  expect(screen.queryByRole('button', { name: '予約を取り直す' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'この内容で予約する' })).toBeNull();
});

it('フォームに元からあるアレルギーの欄が予約で断られたら、その欄の下に理由を出し、回答を直して送ってもらう', async () => {
  allergyForm = true;
  formBookingFailure = () => reply({ success: false, error: 'invalid_allergy_text', code: 'invalid_allergy_text', message: 'そのほかのアレルギーは文字で書いてください' }, 400);
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.change(screen.getByRole('textbox', { name: /食べ物のアレルギー/ }), { target: { value: '★★' } });
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  expect(await screen.findByText('そのほかのアレルギーは文字で書いてください。アレルギーの回答を直して、もう一度送ってください。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '予約を取り直す' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '回答を直す' }));
  // 直す欄の下に理由が出る
  expect(await screen.findByText('そのほかのアレルギーは文字で書いてください')).toBeTruthy();
  expect(screen.getByRole('textbox', { name: /食べ物のアレルギー/ })).toBeTruthy();
});

it.each([
  ['ちょうど100', 'あ'.repeat(100), 100], ['101', 'あ'.repeat(101), 101], ['「その他：」＋100', `その他：${'あ'.repeat(100)}`, 100], ['98文字＋「…」', `${'あ'.repeat(98)}…`, 101], ['「ｶﾞ」×100', 'ｶﾞ'.repeat(100), 100],
] as const)('フォームのアレルギーの欄の文字数：%s は、出す数字と送る前の確かめが同じ', async (_name, value, length) => {
  allergyForm = true; failFormBooking = false;
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.change(screen.getByRole('textbox', { name: /食べ物のアレルギー/ }), { target: { value } });
  expect(screen.getByText(`${length}/100文字`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  if (length <= 100) await screen.findByText(/次回のご予約/);
  else {
    expect(await screen.findByText('アレルギーは32個まで、1つ100文字以内で入力してください')).toBeTruthy();
    expect(writes.filter(w => w.path.endsWith('/submit'))).toHaveLength(0);
  }
});

it('受付済みの予約が付いていない競合は、本人に同じ日時・人数の別の受付済みがあっても予約済みと見せない', async () => {
  failFormBooking = false;
  formBookingFailure = () => reply({ success: false, error: 'request_conflict' }, 409);
  mineRows = submitted => { const seat = submitted?.['予約'] as { startsAt: string; guestCount: number } | undefined; return seat ? [{ ...booking('confirmed'), id: 'other', startsAt: seat.startsAt, guestCount: seat.guestCount }] : []; };
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  // お店が状態を付けていない競合は、受け付けたかどうか分からない：「確認できません」
  expect(await screen.findByText('ご予約を受け付けたか確認できませんでした。少し待ってから「予約を取り直す」を押してください。回答は保存されています。')).toBeTruthy();
  expect(screen.queryByText(/次回のご予約.*が決まりました/)).toBeNull();
  expect(screen.queryByText(/ご予約はすでに受け付けています/)).toBeNull();
  // 本人の予約一覧は読みにいかない（似た予約から推測しない）
  expect(vi.mocked(fetch).mock.calls.some(([input]) => new URL(String(input), window.location.origin).pathname === '/api/liff/restaurant/reservations')).toBe(false);
});

it('お店が今回の予約を読み直せなかった競合は、失敗と言い切らず、確かめられないことを出して取り直せるようにする', async () => {
  formBookingFailure = () => reply({ success: false, error: 'request_conflict', bookingCheck: 'unavailable' }, 409);
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  expect(await screen.findByText('ご予約を受け付けたか確認できませんでした。少し待ってから「予約を取り直す」を押してください。回答は保存されています。')).toBeTruthy();
  expect(screen.queryByText(/受け付けられませんでした/)).toBeNull();
  expect(screen.queryByText(/次回のご予約.*が決まりました/)).toBeNull();
  // 取り直すと、お店がもう一度読み直す（ここでは受付済みが分かった）
  formBookingFailure = () => reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', booking: booking('confirmed') }, 409);
  fireEvent.click(screen.getByRole('button', { name: '予約を取り直す' }));
  expect(await screen.findByText(/次回のご予約.*が決まりました/)).toBeTruthy();
});

// 対応表（lib/seat-form-booking-outcome.ts）の升を、本物の画面の流れで全部確かめる。完了先があるフォームで、
// 受付済み以外の升は完了先へ移らず文を出す。受付済みと言うのは、お店が予約そのものを confirmed で返した升だけ。
const CANCELLED = 'このご予約は取り消されています。改めて予約する時は、回答を直して日時を選び直してください。';
const UNKNOWN = 'ご予約を受け付けたか確認できませんでした。少し待ってから「予約を取り直す」を押してください。回答は保存されています。';
const SEAT_TABLE: Array<[string, () => Response, string | null, 'retry' | 'fix' | 'booked']> = [
  ['200・予約 cancelled', () => reply({ success: true, data: booking('cancelled') }), CANCELLED, 'fix'],
  ['200・予約 pending', () => reply({ success: true, data: booking('pending') }), UNKNOWN, 'retry'],
  ['200・状態なし', () => reply({ success: true, data: { id: 'r1' } }), UNKNOWN, 'retry'],
  ['409 request_conflict・予約 confirmed', () => reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', booking: booking('confirmed') }, 409), 'ご予約はすでに受け付けています。あとから変えた内容はお店に届いていません。変える場合はお店へご連絡ください。', 'booked'],
  ['409 request_conflict・bookingCheck cancelled', () => reply({ success: false, error: 'request_conflict', bookingCheck: 'cancelled' }, 409), CANCELLED, 'fix'],
  ['409 request_conflict・bookingCheck not_confirmed', () => reply({ success: false, error: 'request_conflict', bookingCheck: 'not_confirmed' }, 409), 'このご予約は受け付けられませんでした。日時を選び直してください。回答は保存されています。', 'retry'],
  ['409 request_conflict・bookingCheck unavailable', () => reply({ success: false, error: 'request_conflict', bookingCheck: 'unavailable' }, 409), UNKNOWN, 'retry'],
  ['409 request_conflict・印なし', () => reply({ success: false, error: 'request_conflict' }, 409), UNKNOWN, 'retry'],
  ['409 hold_expired', () => reply({ success: false, error: 'hold_expired' }, 409), 'お取りしていた時間が過ぎました。日時を選び直してください。回答は保存されています。', 'retry'],
  ['409 slot_conflict（埋まった）', () => reply({ success: false, error: 'slot_conflict' }, 409), 'この時刻はほかの方の予約で埋まりました。日時を選び直してください。回答は保存されています。', 'retry'],
  ['409 slot_conflict（受付の内容が変わった）', () => reply({ success: false, error: 'slot_conflict', reason: 'conditions_changed' }, 409), 'お店の受付の内容が変わりました。日時を選び直してください。回答は保存されています。', 'retry'],
  ['409 course_period_unavailable', () => reply({ success: false, error: 'course_period_unavailable' }, 409), 'このコースは選んだ時刻にはご用意していません。日時を選び直してください。回答は保存されています。', 'retry'],
  ['409 reservation_form_changed', () => reply({ success: false, error: 'reservation_form_changed' }, 409), 'お店の予約フォームが更新されました。回答を確かめて、もう一度送ってください。回答は保存されています。', 'fix'],
  ['400・それ以外の理由', () => reply({ success: false, error: 'saved_answer_required' }, 400), 'このご予約は受け付けられませんでした。回答を確かめて、もう一度送ってください。回答は保存されています。', 'fix'],
  ['404', () => reply({ success: false, error: 'not_found' }, 404), 'このご予約は受け付けられませんでした。お店へお問い合わせください。回答は保存されています。', 'retry'],
  ['500', () => reply({ success: false, error: 'booking_failed' }, 500), UNKNOWN, 'retry'],
  ['500 なのに受付済みの印と予約（表に無い返事）', () => reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', booking: booking('confirmed') }, 500), UNKNOWN, 'retry'],
  ['409 受付済みの予約だが印なし（表に無い返事）', () => reply({ success: false, error: 'request_conflict', booking: booking('confirmed') }, 409), UNKNOWN, 'retry'],
  ['409 slot_conflict・cancelled', () => reply({ success: false, error: 'slot_conflict', bookingCheck: 'cancelled' }, 409), CANCELLED, 'fix'],
  ['409 slot_conflict・processing が続く', () => reply({ success: false, error: 'slot_conflict', bookingCheck: 'processing' }, 409), 'ご予約を処理しています。少し待ってから「予約を取り直す」を押してください。回答は保存されています。', 'retry'],
  ['通信の失敗', () => { throw new TypeError('Failed to fetch'); }, UNKNOWN, 'retry'],
];
for (const [label, failure, text, mode] of SEAT_TABLE) {
  it(`フォームの席予約「${label}」→ 対応表の文`, async () => {
    thanksUrl = true;
    formBookingFailure = failure;
    await open('apps', 'page=form&id=f');
    fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
    fireEvent.click(screen.getByRole('button', { name: '送信する' }));
    expect(await screen.findByText(text!, {}, { timeout: 3000 })).toBeTruthy();
    if (mode === 'booked') {
      expect(screen.getByText(/次回のご予約.*が決まりました/)).toBeTruthy();
      return;
    }
    expect(screen.queryByText(/次回のご予約/)).toBeNull();
    expect(screen.queryByText(/承認待ち|確認待ち|受け付けています/)).toBeNull();
    if (mode === 'fix') {
      // 同じ回答で取り直しても通らないので「回答を直す」だけ
      expect(screen.queryByRole('button', { name: '予約を取り直す' })).toBeNull();
      expect(screen.getByRole('button', { name: '回答を直す' })).toBeTruthy();
    } else {
      expect(screen.getByRole('button', { name: '予約を取り直す' })).toBeTruthy();
    }
  });
}

it('完了先があるフォームでも、最初の送信で受付済みの予約とぶつかった時は移らずに案内を出す', async () => {
  thanksUrl = true; allergyForm = true;
  formBookingFailure = () => reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', savedAllergies: [{ kind: 'option', value: 'えび' }], savedAllergyNote: 'えび', booking: booking('confirmed') }, 409);
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.change(screen.getByRole('textbox', { name: /食べ物のアレルギー/ }), { target: { value: '卵' } });
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  // 完了先へ移ると、この画面（お礼と案内）は出ない
  expect(await screen.findByText('ご予約はすでに受け付けています。アレルギーは前の内容（えび）のままです。変えたい時はお店へご連絡ください。')).toBeTruthy();
  expect(screen.getByText(/次回のご予約.*が決まりました/)).toBeTruthy();
});

it('完了先があるフォームで、ぶつからずに予約できた時は今までどおり完了先へ移る（対照）', async () => {
  thanksUrl = true; failFormBooking = false;
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await waitFor(() => expect(writes.filter(w => w.path.endsWith('/form-booking'))).toHaveLength(1));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(screen.queryByText(/次回のご予約/)).toBeNull();
});

it('同じ鍵の同時送信で処理中と返ったら、満席と言わずに同じ組を1回だけ送り直し、受付済みなら予約済みにする', async () => {
  let calls = 0;
  formBookingFailure = () => (++calls === 1 ? reply({ success: false, error: 'slot_conflict', bookingCheck: 'processing' }, 409) : reply({ success: true, data: booking('confirmed') }));
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  expect(await screen.findByText(/次回のご予約.*が決まりました/, {}, { timeout: 3000 })).toBeTruthy();
  expect(screen.queryByText(/ほかの方の予約で埋まりました/)).toBeNull();
  const reserves = writes.filter(w => w.path.endsWith('/form-booking'));
  expect(reserves).toHaveLength(2);
  expect(reserves[1]!.body).toEqual(reserves[0]!.body);
});

it('終わりの画面で答えていない送信は、未回答の印を付けて送る（品目は付けない）', async () => {
  failFormBooking = false;
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await screen.findByText(/次回のご予約/);
  const [sent] = writes.filter(w => w.path.endsWith('/form-booking'));
  expect(sent!.body).toEqual({ formId: 'f', blockId: 'b', submissionKey: expect.any(String), allergyUnanswered: true });
});

it('終わりの画面で選んだ品目を送った後に応答が切れたら、取り直しでも同じ品目の組を送り、保存済みと違えば前の内容のままと出す', async () => {
  let calls = 0;
  formBookingFailure = () => {
    calls += 1;
    if (calls === 1) return reply({ success: false, code: 'allergy_required', message: '食べられない物を選んでください', allergyLabel: '食べられない物', allergyOptions: ['卵', 'えび'] }, 400);
    if (calls === 2) throw new TypeError('Failed to fetch');
    return reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', savedAllergies: [{ kind: 'option', value: 'えび' }], savedAllergyNote: 'えび', booking: booking('confirmed') }, 409);
  };
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await screen.findByText('ご予約には食べられない物の回答が必要です。選んでから予約してください。');
  fireEvent.click(screen.getByRole('button', { name: /食べられない物/ }));
  const sheet = await allergySheet();
  fireEvent.click(within(sheet).getByRole('checkbox', { name: '卵' }));
  fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '予約を取り直す' }));
  expect(await screen.findByText('ご予約はすでに受け付けています。食べられない物は前の内容（えび）のままです。変えたい時はお店へご連絡ください。')).toBeTruthy();
  const reserves = writes.filter(w => w.path.endsWith('/form-booking'));
  expect(reserves).toHaveLength(3);
  expect(reserves[1]!.body).toMatchObject({ allergies: [{ kind: 'option', value: '卵' }] });
  expect(reserves[2]!.body).toEqual(reserves[1]!.body);
  expect(reserves[2]!.body).not.toHaveProperty('allergyUnanswered');
});

it('取り直しで送った組（終わりの画面で選んだ品目）が断られたら、フォームの欄ではなく、閉じていた終わりの画面の欄を戻して理由を出す', async () => {
  allergyForm = true;
  let calls = 0;
  formBookingFailure = () => {
    calls += 1;
    if (calls === 1) return reply({ success: false, code: 'allergy_required', message: '食べられない物を選んでください', allergyLabel: '食べられない物', allergyOptions: ['卵', 'えび'] }, 400);
    if (calls === 2) throw new TypeError('Failed to fetch');
    return reply({ success: false, error: 'invalid_allergy_text', code: 'invalid_allergy_text', message: 'そのほかのアレルギーは文字で書いてください' }, 400);
  };
  await open('apps', 'page=form&id=f');
  fireEvent.click(await screen.findByRole('radio', { name: '18:00' }));
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await screen.findByText('ご予約には食べられない物の回答が必要です。選んでから予約してください。');
  fireEvent.click(screen.getByRole('button', { name: /食べられない物/ }));
  const sheet = await allergySheet();
  fireEvent.click(within(sheet).getByRole('checkbox', { name: '卵' }));
  fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '予約を取り直す' }));
  // 終わりの画面の欄が戻り、理由はその欄の下に1回だけ。フォームの欄を直す案内は出さない
  expect(await screen.findByText('ご予約には食べられない物の回答が必要です。選んでから予約してください。')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'この内容で予約する' })).toBeTruthy();
  expect(screen.getAllByText(/そのほかのアレルギーは文字で書いてください/)).toHaveLength(1);
  expect(screen.queryByText(/アレルギーの回答を直して、もう一度送ってください/)).toBeNull();
  const reserves = writes.filter(w => w.path.endsWith('/form-booking'));
  expect(reserves[2]!.body).toEqual(reserves[1]!.body);
});

// 予約の欄が2つある時：組・項目名・保存済みの案内は欄ごと。1つの答えを別の欄へ使い回さない。
// 店ごとの模擬：未回答の印なら、聞く店は allergy_required（その店の項目名・候補）、聞かない店は受付済み。
// 品目つきなら、drop の欄は1回目の応答を切る。saved の欄は保存済みと違うと 409（その欄の保存内容）。
type SeatSim = { asks: boolean; label: string; options: string[]; pick?: string; drop?: boolean; saved?: string };
const SEAT_SCENARIOS: Array<[string, { storeId: string; first: boolean }, Record<'b' | 'b2', SeatSim>]> = [
  ['別の店で両方が聞く', { storeId: 'st2', first: false }, {
    b: { asks: true, label: '食べられない物', options: ['卵', 'えび'], pick: '卵' },
    b2: { asks: true, label: 'アレルギー（2軒目）', options: ['そば', '卵'], pick: '卵', drop: true, saved: 'そば' },
  }],
  ['別の店で両方が聞く（答える順を逆）', { storeId: 'st2', first: true }, {
    b: { asks: true, label: '食べられない物', options: ['卵', 'えび'], pick: 'えび', drop: true, saved: '卵' },
    b2: { asks: true, label: 'アレルギー（2軒目）', options: ['そば', '卵'], pick: 'そば' },
  }],
  ['同じ店で両方が聞く', { storeId: 'st', first: false }, {
    b: { asks: true, label: '食べられない物', options: ['卵', 'えび'], pick: '卵', saved: 'えび' },
    b2: { asks: true, label: '食べられない物', options: ['卵', 'えび'], pick: 'えび', drop: true },
  }],
  ['片方だけが聞く（2つ目）', { storeId: 'st2', first: false }, {
    b: { asks: false, label: '', options: [] },
    b2: { asks: true, label: 'アレルギー（2軒目）', options: ['そば', '卵'], pick: 'そば', drop: true, saved: '卵' },
  }],
  ['片方だけが聞く（1つ目・順を逆）', { storeId: 'st2', first: true }, {
    b: { asks: true, label: '食べられない物', options: ['卵', 'えび'], pick: '卵', drop: true, saved: 'えび' },
    b2: { asks: false, label: '', options: [] },
  }],
];
for (const [label, seat2, sims] of SEAT_SCENARIOS) {
  it(`予約の欄が2つ（${label}）：最初の送信・取り直し・変更が届いていない案内が欄ごと`, async () => {
    secondSeat = seat2;
    const dropped = new Set<string>();
    formBookingFailure = (body) => {
      const id = body.blockId as 'b' | 'b2'; const sim = sims[id];
      if (body.allergyUnanswered === true) return sim.asks
        ? reply({ success: false, code: 'allergy_required', message: `${sim.label}を選んでください`, allergyLabel: sim.label, allergyOptions: sim.options }, 400)
        : reply({ success: true, data: { ...booking('confirmed'), id } });
      if (sim.drop && !dropped.has(id)) { dropped.add(id); throw new TypeError('Failed to fetch'); }
      if (sim.saved) return reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', savedAllergies: [{ kind: 'option', value: sim.saved }], savedAllergyNote: sim.saved, booking: { ...booking('confirmed'), id } }, 409);
      return reply({ success: true, data: { ...booking('confirmed'), id } });
    };
    await open('apps', 'page=form&id=f');
    await screen.findAllByRole('radio', { name: '18:00' });
    for (const radio of screen.getAllByRole('radio', { name: '18:00' })) fireEvent.click(radio);
    fireEvent.click(screen.getByRole('button', { name: '送信する' }));
    const order: Array<'b' | 'b2'> = seat2.first ? ['b2', 'b'] : ['b', 'b2'];
    for (const id of order) {
      const sim = sims[id];
      if (!sim.asks) continue;
      expect(await screen.findByText(`ご予約には${sim.label}の回答が必要です。選んでから予約してください。`)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: new RegExp(sim.label.replace(/[()（）]/g, '.')) }));
      const sheet = await allergySheet();
      // この欄の店の候補が出て、前の欄で選んだ物は持ち込まない
      for (const option of sim.options) expect((within(sheet).getByRole('checkbox', { name: option }) as HTMLInputElement).checked).toBe(false);
      fireEvent.click(within(sheet).getByRole('checkbox', { name: sim.pick! }));
      fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
      if (sim.drop) {
        expect(await screen.findByText(UNKNOWN)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: '予約を取り直す' }));
      }
    }
    await waitFor(() => expect(document.body.textContent?.match(/次回のご予約（[^）]+）が決まりました/g) ?? []).toHaveLength(2));
    // 変更が届いていない案内は、保存済みと違った欄の分だけ、その欄の店の項目名と保存内容で
    const expected = order.filter(id => sims[id].asks && sims[id].saved).map(id => `ご予約はすでに受け付けています。${sims[id].label}は前の内容（${sims[id].saved}）のままです。変えたい時はお店へご連絡ください。`);
    const status = screen.queryByRole('status');
    expect(status?.textContent ?? '').toBe(expected.join('\n'));
    // 各欄に送った組：未回答の印 →（聞いた欄だけ）その欄で選んだ品目 →（切れた欄だけ）同じ組。受付済みになった欄は送り直さない。
    const sent = writes.filter(w => w.path.endsWith('/form-booking')).map(w => w.body);
    for (const id of ['b', 'b2'] as const) {
      const sim = sims[id];
      const mine = sent.filter(body => body.blockId === id);
      expect(mine[0]).toMatchObject({ blockId: id, allergyUnanswered: true });
      expect(mine[0]).not.toHaveProperty('allergies');
      if (!sim.asks) { expect(mine).toHaveLength(1); continue; }
      expect(mine[1]).toMatchObject({ blockId: id, allergies: [{ kind: 'option', value: sim.pick }] });
      expect(mine[1]).not.toHaveProperty('allergyUnanswered');
      expect(mine).toHaveLength(sim.drop ? 3 : 2);
      if (sim.drop) expect(mine[2]).toEqual(mine[1]);
    }
  });
}

it('予約の欄が2つ：前の欄だけが品目を聞き、後の欄が聞く前に保存済みとぶつかったら、後の欄の案内は前の欄の項目名を使わない', async () => {
  secondSeat = { storeId: 'st2', first: false };
  formBookingFailure = (body) => {
    if (body.blockId === 'b') return body.allergyUnanswered === true
      ? reply({ success: false, code: 'allergy_required', message: '店Aの品目を選んでください', allergyLabel: '店Aの品目', allergyOptions: ['卵', 'えび'] }, 400)
      : reply({ success: true, data: { ...booking('confirmed'), id: 'b' } });
    return reply({ success: false, error: 'request_conflict', bookingCheck: 'confirmed', savedAllergies: [{ kind: 'option', value: 'そば' }], savedAllergyNote: 'そば', booking: { ...booking('confirmed'), id: 'b2' } }, 409);
  };
  await open('apps', 'page=form&id=f');
  await screen.findAllByRole('radio', { name: '18:00' });
  for (const radio of screen.getAllByRole('radio', { name: '18:00' })) fireEvent.click(radio);
  fireEvent.click(screen.getByRole('button', { name: '送信する' }));
  await screen.findByText('ご予約には店Aの品目の回答が必要です。選んでから予約してください。');
  fireEvent.click(screen.getByRole('button', { name: /店Aの品目/ }));
  const sheet = await allergySheet();
  fireEvent.click(within(sheet).getByRole('checkbox', { name: '卵' }));
  fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }));
  // 後の欄の店は項目名を聞いていないので「アレルギー」。前の欄の「店Aの品目」を混ぜない
  await waitFor(() => expect(screen.queryByRole('status')?.textContent).toBe('ご予約はすでに受け付けています。アレルギーは前の内容（そば）のままです。変えたい時はお店へご連絡ください。'));
  expect(document.body.textContent?.match(/次回のご予約（[^）]+）が決まりました/g) ?? []).toHaveLength(2);
});
