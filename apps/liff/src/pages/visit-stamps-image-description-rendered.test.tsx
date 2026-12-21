// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import VisitStamps from './visit-stamps.js';

const requests = vi.hoisted(() => ({ cards: vi.fn(), paperRequests: vi.fn(), card: vi.fn(), showReward: vi.fn(), useReward: vi.fn(), requestPaper: vi.fn(), uploadPaperPhoto: vi.fn() }));
vi.mock('@line/liff', () => ({ default: { closeWindow: vi.fn() } }));
vi.mock('../lib/api.js', () => ({
  api: { customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: {} } }), liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountId: 'account', accountName: 'お店' } }), bookingSettings: vi.fn().mockResolvedValue({}) },
  visitStampsApi: requests,
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

it('飾りの背景は読み上げない', async () => {
  const card = { id: 'card', name: '来店スタンプ', accountIds: ['account'], active: true, version: 1, expectedVersion: 1, settings: { mode: 'visit', amountUnit: 1000, maxPerVisit: 3, firstVisitBonus: 0, expiryMonths: 6, timezone: 'Asia/Tokyo', multipliers: [], rankMultipliers: [], rewards: [{ id: 'reward', name: '特典', stamps: 5 }], backgroundImageUrl: 'https://example.test/background.png' } };
  const wallet = { cardId: 'card', friendId: 'friend', balance: 1, earnedTotal: 1, expiresAt: null };
  requests.cards.mockResolvedValue({ success: true, data: [{ card, wallet }] });
  const rendered = render(<VisitStamps />);
  expect(await screen.findByText('来店スタンプ', { selector: 'h1' })).toBeTruthy();
  expect(rendered.container.querySelector('img[src="https://example.test/background.png"]')?.getAttribute('alt')).toBe('');
});
