// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { FormLayout } from '@line-crm/shared';
import Form from './form.js';
import { CustomerStyleContext } from '../components/customer-style-scope.js';

vi.mock('../lib/api.js', () => ({
  api: {
    getForm: vi.fn(),
    getMyLatestFormAnswer: vi.fn().mockResolvedValue(null),
    submitForm: vi.fn(),
    uploadFormFile: vi.fn(),
    postalSearch: vi.fn(),
    menus: vi.fn(),
    staffOf: vi.fn(),
    availability: vi.fn(),
    createRequest: vi.fn(),
    resolveFormRouting: vi.fn(),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: {} }),
  },
}));

vi.mock('@line/liff', () => ({
  default: { closeWindow: vi.fn(), getAccessToken: vi.fn() },
}));

vi.mock('../lib/user-message.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});

const { api } = await import('../lib/api.js');
const getForm = vi.mocked(api.getForm);
const menus = vi.mocked(api.menus);
const staffOf = vi.mocked(api.staffOf);
const availability = vi.mocked(api.availability);
const resolveFormRouting = vi.mocked(api.resolveFormRouting);

function routedLayout(): FormLayout {
  return {
    version: 2,
    header: [],
    sections: [
      {
        id: 's1',
        name: 'ご相談内容と日時',
        blocks: [
          {
            id: 'q-course',
            kind: 'input',
            type: 'radio',
            name: 'ご希望コース',
            label: 'ご希望コース',
            required: true,
            choices: [
              { id: 'c1', value: '初回', label: '初回' },
              { id: 'c2', value: '継続', label: '継続' },
            ],
          },
          {
            id: 'q-memo',
            kind: 'input',
            type: 'text',
            name: 'ご要望メモ',
            label: 'ご要望メモ',
            required: false,
          },
          {
            id: 'b-routed',
            kind: 'input',
            type: 'booking',
            name: '来店予約',
            label: 'ご希望日時',
            required: true,
            booking: {
              menuId: '',
              daysAhead: 14,
              routing: {
                enabled: true,
                rules: [
                  {
                    conditions: [{ questionId: 'q-course', op: 'is', value: '継続' }],
                    target: { menuId: 'm2', staffId: 's2' },
                  },
                ],
                fallback: { menuId: 'm1', staffId: 's1' },
              },
            },
          },
        ],
      },
    ],
    options: {
      pageTitle: '予約フォーム',
      sectionHeader: 'pageNumber',
      confirmDialog: { enabled: false },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  const day = new Date(Date.now() + 9 * 3600_000 + 2 * 86400_000).toISOString().slice(0, 10);
  getForm.mockResolvedValue({
    id: 'f-routed',
    name: '予約フォーム',
    description: '',
    layout: routedLayout(),
    isActive: true,
  });
  resolveFormRouting.mockImplementation(async (_id, answers) => ({
    matchedIndex: answers['ご希望コース'] === '継続' ? 0 : -1,
    target: answers['ご希望コース'] === '継続'
      ? { menuId: 'm2', staffId: 's2' }
      : { menuId: 'm1', staffId: 's1' },
    routingToken: answers['ご希望コース'] === '継続' ? 'tok-2' : 'tok-1',
    expiresAt: '2026-12-31T00:00:00Z',
  }));
  menus.mockResolvedValue({
    menus: [
      { id: 'm1', name: '初回カウンセリング', category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 0, sort_order: 0 },
      { id: 'm2', name: '継続メンテナンス', category_label: null, description: null, duration_minutes: 45, buffer_after_minutes: 0, base_price: 0, sort_order: 1 },
    ],
  });
  staffOf.mockImplementation(async (menuId) => ({
    staff: menuId === 'm2'
      ? [{ id: 's2', display_name: '次郎', role: null, profile_image_url: null, bio: null, is_designation_optional: 0, price: 0, duration_minutes: 45 }]
      : [{ id: 's1', display_name: '花子', role: null, profile_image_url: null, bio: null, is_designation_optional: 0, price: 0, duration_minutes: 60 }],
  }));
  availability.mockImplementation(async (_menuId, staffId) => ({
    by_staff: [
      {
        staff_id: staffId ?? 's1',
        display_name: staffId === 's2' ? '次郎' : '花子',
        slots: [
          { date: day, start: '10:00', end: '11:00' },
          { date: day, start: '14:00', end: '15:00' },
        ],
      },
    ],
  }));
});

afterEach(() => {
  cleanup();
});

describe('GL-中-3 振り分け付き予約フォームの再取得抑制', () => {
  it('予約枠の選択や振り分け条件に無関係な欄の入力では再解決・再取得せず、条件欄の変更時だけ再解決する', async () => {
    render(
      <CustomerStyleContext.Provider value={null}>
        <MemoryRouter initialEntries={['/forms/f-routed?liffId=test']}>
          <Routes>
            <Route path="/forms/:id" element={<Form />} />
          </Routes>
        </MemoryRouter>
      </CustomerStyleContext.Provider>,
    );

    const slotButton = await screen.findByRole('button', { name: '10:00' });
    expect(resolveFormRouting).toHaveBeenCalledTimes(1);
    const initialAvailabilityCalls = availability.mock.calls.length;

    // 予約枠を押しても resolveFormRouting や availability を再実行しない
    fireEvent.click(slotButton);
    expect(await screen.findByText(/を選んでいます/)).toBeTruthy();
    expect(resolveFormRouting).toHaveBeenCalledTimes(1);
    expect(availability).toHaveBeenCalledTimes(initialAvailabilityCalls);

    // 振り分け条件と無関係な自由記述欄へ入力しても再実行しない
    const memoInput = screen.getByLabelText(/ご要望メモ/);
    fireEvent.change(memoInput, { target: { value: '駐車場希望' } });
    expect(resolveFormRouting).toHaveBeenCalledTimes(1);
    expect(availability).toHaveBeenCalledTimes(initialAvailabilityCalls);

    // 振り分け条件の質問を変えたときだけ再解決し、行き先が変わったら古い枠選択を外す
    fireEvent.click(screen.getByLabelText('継続'));
    await waitFor(() => {
      expect(resolveFormRouting).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(/継続メンテナンス/)).toBeTruthy();
    expect(screen.queryByText(/を選んでいます/)).toBeNull();
  });
});
