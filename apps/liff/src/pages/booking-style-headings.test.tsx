// @vitest-environment happy-dom
import type { AccountStyle } from '@line-crm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerStyleScope from '../components/customer-style-scope.js';
import DateTimePicker from '../components/date-time-picker.js';
import Booking from './booking.js';
import { api, type MenuItem, type StaffItem } from '../lib/api.js';

const identity = vi.hoisted(() => ({ account: 'acc-1', user: 'user-1' }));
vi.mock('../lib/liff-auth.js', () => ({ getLiffId: () => identity.account, getLineUserId: () => identity.user }));
vi.mock('../components/repeat-card.js', () => ({ default: () => null }));
vi.mock('@line/liff', () => ({ default: { closeWindow: vi.fn() } }));
vi.mock('../lib/api.js', () => ({
  api: {
    liffConfig: vi.fn(),
    menus: vi.fn(),
    staffOf: vi.fn(),
    addons: vi.fn(),
    storePhotos: vi.fn(),
    bookingSettings: vi.fn(),
    customerLook: vi.fn(),
    availability: vi.fn(),
  },
}));
vi.mock('../lib/user-message.js', async original => ({ ...await original<typeof import('../lib/user-message.js')>(), logFailure: vi.fn() }));

const memory = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  },
});

const sampleMenu: MenuItem = {
  id: 'menu-1',
  name: '見本コース',
  category_label: null,
  description: null,
  duration_minutes: 60,
  buffer_after_minutes: 0,
  base_price: 5000,
  price_mode: 'fixed',
  sort_order: 0,
};
const optionalStaff: StaffItem = {
  id: 'staff-any',
  display_name: '指名なし',
  role: null,
  profile_image_url: null,
  bio: null,
  is_designation_optional: 1,
  price: 5000,
  duration_minutes: 60,
};
const designatedStaff: StaffItem = {
  id: 'staff-1',
  display_name: '見本枠A',
  role: null,
  profile_image_url: null,
  bio: null,
  is_designation_optional: 0,
  price: 5000,
  duration_minutes: 60,
};

beforeEach(() => {
  vi.clearAllMocks();
  memory.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-01T03:00:00Z'));
  vi.mocked(api.menus).mockResolvedValue({ menus: [sampleMenu] });
  vi.mocked(api.staffOf).mockResolvedValue({ staff: [optionalStaff, designatedStaff] });
  vi.mocked(api.addons).mockResolvedValue([]);
  vi.mocked(api.storePhotos).mockResolvedValue([]);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60 });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: {} } } as never);
  vi.mocked(api.availability).mockResolvedValue({
    by_staff: [{ staff_id: 'staff-1', display_name: '見本枠A', slots: [{ date: '2026-11-02', start: '11:00', end: '12:00' }] }],
    closed_dates: [],
  } as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const CASES: ReadonlyArray<{
  style: AccountStyle;
  title: string;
  menuHeading: string;
  steps: [string, string, string, string];
  chooseStaffButton: string;
  staffHeading: string;
  datetimeHeading: string;
  emptyNamedHint: string;
  emptyOptionalHint: string;
  rechooseStaffButton: string;
}> = [
  {
    style: 'standard',
    title: 'ご予約',
    menuHeading: 'メニューを選んでください',
    steps: ['1 メニュー', '2 担当', '3 日時', '4 確認'],
    chooseStaffButton: '担当を選ぶ',
    staffHeading: '担当を選んでください',
    datetimeHeading: '日時を選んでください',
    emptyNamedHint: '次の週を見るか、担当を「指名なし」にすると見つかることがあります。',
    emptyOptionalHint: '次の週を見るか、担当を選び直してください。',
    rechooseStaffButton: '担当を選び直す',
  },
  {
    style: 'ec',
    title: 'ご予約',
    menuHeading: 'メニューを選んでください',
    steps: ['1 メニュー', '2 担当', '3 日時', '4 確認'],
    chooseStaffButton: '担当を選ぶ',
    staffHeading: '担当を選んでください',
    datetimeHeading: '日時を選んでください',
    emptyNamedHint: '次の週を見るか、担当を「指名なし」にすると見つかることがあります。',
    emptyOptionalHint: '次の週を見るか、担当を選び直してください。',
    rechooseStaffButton: '担当を選び直す',
  },
  {
    style: 'restaurant',
    title: 'ご予約',
    menuHeading: 'コースを選んでください',
    steps: ['1 コース', '2 担当', '3 日時', '4 確認'],
    chooseStaffButton: '担当を選ぶ',
    staffHeading: '担当を選んでください',
    datetimeHeading: '日時を選んでください',
    emptyNamedHint: '次の週を見るか、担当を「指名なし」にすると見つかることがあります。',
    emptyOptionalHint: '次の週を見るか、担当を選び直してください。',
    rechooseStaffButton: '担当を選び直す',
  },
  {
    style: 'salon',
    title: 'ご予約',
    menuHeading: 'メニューを選んでください',
    steps: ['1 メニュー', '2 担当', '3 日時', '4 確認'],
    chooseStaffButton: '担当を選ぶ',
    staffHeading: '担当を選んでください',
    datetimeHeading: '日時を選んでください',
    emptyNamedHint: '次の週を見るか、担当を「指名なし」にすると見つかることがあります。',
    emptyOptionalHint: '次の週を見るか、担当を選び直してください。',
    rechooseStaffButton: '担当を選び直す',
  },
  {
    style: 'consult',
    title: '面談の予約',
    menuHeading: '面談の種類を選んでください',
    steps: ['1 面談の種類', '2 担当', '3 日時', '4 確認'],
    chooseStaffButton: '担当を選ぶ',
    staffHeading: '担当を選んでください',
    datetimeHeading: '日時を選んでください',
    emptyNamedHint: '次の週を見るか、担当を「指名なし」にすると見つかることがあります。',
    emptyOptionalHint: '次の週を見るか、担当を選び直してください。',
    rechooseStaffButton: '担当を選び直す',
  },
  {
    style: 'lesson',
    title: 'ご予約',
    menuHeading: 'クラスを選んでください',
    steps: ['1 クラス', '2 講師', '3 日時', '4 確認'],
    chooseStaffButton: '担当を選ぶ',
    staffHeading: '担当を選んでください',
    datetimeHeading: '日時を選んでください',
    emptyNamedHint: '次の週を見るか、担当を「指名なし」にすると見つかることがあります。',
    emptyOptionalHint: '次の週を見るか、担当を選び直してください。',
    rechooseStaffButton: '担当を選び直す',
  },
  {
    style: 'hotel',
    title: 'ご予約',
    menuHeading: 'プランを選んでください',
    steps: ['1 プラン', '2 お部屋・施設', '3 日時', '4 確認'],
    chooseStaffButton: 'お部屋・施設を選ぶ',
    staffHeading: 'お部屋・施設を選んでください',
    datetimeHeading: '日時を選んでください',
    emptyNamedHint: '次の週を見るか、お部屋・施設を「おまかせ」にすると見つかることがあります。',
    emptyOptionalHint: '次の週を見るか、お部屋・施設を選び直してください。',
    rechooseStaffButton: 'お部屋・施設を選び直す',
  },
];

it.each(CASES)('スタイル $style の予約・担当選択・日時選択の見出しと手順を固定する', async (expected) => {
  identity.account = `acc-${expected.style}`;
  vi.mocked(api.liffConfig).mockResolvedValue({
    success: true,
    data: { accountId: identity.account, accountName: '見本店', botBasicId: '@sample', style: expected.style },
  } as never);

  const flow = render(
    <MemoryRouter initialEntries={['/booking']}>
      <CustomerStyleScope>
        <Booking />
      </CustomerStyleScope>
    </MemoryRouter>,
  );

  expect((await screen.findByRole('heading', { level: 2 })).textContent).toBe(expected.menuHeading);
  expect(within(screen.getByRole('banner')).getByText(expected.title)).toBeTruthy();
  const stepperItems = within(await screen.findByRole('list', { name: '予約の手順' }))
    .getAllByRole('listitem')
    .map(item => item.textContent?.trim());
  expect(stepperItems).toEqual(expected.steps);

  fireEvent.click(screen.getByRole('button', { name: /見本コース/ }));
  await act(async () => {});
  const chooseStaff = await screen.findByRole('button', { name: expected.chooseStaffButton });
  await waitFor(() => expect((chooseStaff as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(chooseStaff);

  expect((await screen.findByRole('heading', { level: 2, name: expected.staffHeading })).textContent).toBe(expected.staffHeading);
  fireEvent.click(await screen.findByRole('button', { name: /見本枠A/ }));
  const chooseDatetime = await screen.findByRole('button', { name: '日時を選ぶ' });
  await waitFor(() => expect((chooseDatetime as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(chooseDatetime);

  expect((await screen.findByRole('heading', { level: 2, name: expected.datetimeHeading })).textContent).toBe(expected.datetimeHeading);
  flow.unmount();

  vi.mocked(api.availability).mockResolvedValue({ by_staff: [], closed_dates: [] } as never);
  const emptyDesignated = render(
    <CustomerStyleScope>
      <DateTimePicker
        menu={sampleMenu}
        staff={designatedStaff}
        selected={null}
        onSelect={vi.fn()}
        onConfirm={vi.fn()}
        onBackToStaff={vi.fn()}
      />
    </CustomerStyleScope>,
  );
  expect(await screen.findByText('この週は空きがありません')).toBeTruthy();
  expect(screen.getByText(expected.emptyNamedHint)).toBeTruthy();
  expect(screen.getByRole('button', { name: expected.rechooseStaffButton })).toBeTruthy();
  emptyDesignated.unmount();

  const emptyOptional = render(
    <CustomerStyleScope>
      <DateTimePicker
        menu={sampleMenu}
        staff={optionalStaff}
        selected={null}
        onSelect={vi.fn()}
        onConfirm={vi.fn()}
        onBackToStaff={vi.fn()}
      />
    </CustomerStyleScope>,
  );
  expect(await screen.findByText('この週は空きがありません')).toBeTruthy();
  expect(screen.getByText(expected.emptyOptionalHint)).toBeTruthy();
  expect(screen.getByRole('button', { name: expected.rechooseStaffButton })).toBeTruthy();
  emptyOptional.unmount();
});
