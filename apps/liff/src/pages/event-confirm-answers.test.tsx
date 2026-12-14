// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import EventConfirm from './event-confirm.js';
import { api } from '../lib/api.js';
import { LiffApiError } from '../lib/api-error.js';

vi.mock('../lib/api.js', () => ({
  api: {
    getEvent: vi.fn(),
    getEventSlots: vi.fn(),
    createEventBooking: vi.fn(),
    customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: {} } }),
    liffConfig: vi.fn().mockResolvedValue({ data: {} }),
  },
}));
vi.mock('../lib/user-message.js', async (original) => ({
  ...(await original<typeof import('../lib/user-message.js')>()),
  logFailure: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(api.getEvent).mockReset().mockResolvedValue({
    id: 'event',
    name: '相談会',
    requires_approval: 0,
    cancel_deadline_hours_before: 24,
    questions: [
      { id: 'q_radio', label: '参加方法', type: 'radio', required: true, options: ['会場', 'オンライン'] },
      { id: 'q_opt', label: '任意メモ', type: 'text', required: false, options: null },
    ],
  } as Awaited<ReturnType<typeof api.getEvent>>);
  vi.mocked(api.getEventSlots).mockReset().mockResolvedValue({
    items: [{ id: 'slot', starts_at: '2099-10-20T01:00:00Z', ends_at: '2099-10-20T02:00:00Z' }],
  } as Awaited<ReturnType<typeof api.getEventSlots>>);
  vi.mocked(api.createEventBooking).mockReset();
});

afterEach(cleanup);

function openConfirm() {
  render(
    <MemoryRouter initialEntries={['/events/event/confirm?slotId=slot&liffId=account']}>
      <Routes>
        <Route path="/events/:id/confirm" element={<EventConfirm />} />
        <Route path="/events/:id/done" element={<p>完了画面</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

it('Workerが400とfieldErrorsを返したとき該当質問に理由を表示し、直して新しい受付キーで再送信できる', async () => {
  vi.mocked(api.createEventBooking)
    .mockRejectedValueOnce(
      new LiffApiError(400, {
        success: false,
        error: {
          code: 'invalid_answers',
          message: '質問への回答を確認してください。',
          requestId: 'req-1',
          fieldErrors: [{ field: 'answers.q_radio', message: '選択肢から選んでください。' }],
        },
      }),
    )
    .mockResolvedValueOnce({ id: 'booking-1', status: 'confirmed' });

  openConfirm();
  fireEvent.click(await screen.findByLabelText('会場'));
  fireEvent.click(screen.getByRole('button', { name: '申し込む' }));

  expect(await screen.findByText('選択肢から選んでください。')).toBeTruthy();
  expect(screen.getAllByRole('alert').some((el) => el.textContent?.includes('質問への回答を確認してください。'))).toBe(true);
  expect(screen.queryByText('完了画面')).toBeNull();

  fireEvent.click(screen.getByLabelText('オンライン'));
  await waitFor(() => expect(screen.queryByText('選択肢から選んでください。')).toBeNull());

  fireEvent.click(screen.getByRole('button', { name: '申し込む' }));
  expect(await screen.findByText('完了画面')).toBeTruthy();
  expect(vi.mocked(api.createEventBooking)).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.createEventBooking).mock.calls[0][2]).not.toBe(
    vi.mocked(api.createEventBooking).mock.calls[1][2],
  );
});
