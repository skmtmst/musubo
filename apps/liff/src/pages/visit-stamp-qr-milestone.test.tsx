// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { fullWallet, qrAddedWallet, qrNewCardWallet, qrReachedWallet, sampleMilestoneCard } from './visit-stamp-milestone-fixtures.js';
import { MILESTONE_FULL_TITLE, MILESTONE_KEEPS_STAMPS, MILESTONE_PENDING_LONG, MILESTONE_QR_NEW_CARD, MILESTONE_QR_PENDING_TITLE, MILESTONE_QR_PREVIOUS_NOTE } from './visit-stamp-milestone.js';

const fx = vi.hoisted(() => ({ redeemQr: vi.fn(), closeWindow: vi.fn() }));
vi.mock('../lib/api.js', () => ({
  api: { customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }), bookingSettings: vi.fn().mockResolvedValue({ data: {} }), liffConfig: vi.fn().mockResolvedValue({ data: { accountId: 'acc-1', accountName: '店舗', botBasicId: '@shop' } }) },
  visitStampsApi: { redeemQr: fx.redeemQr },
}));
vi.mock('@line/liff', () => ({ default: { isInClient: () => true, closeWindow: fx.closeWindow } }));
import VisitStampQr from './visit-stamp-qr.js';

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

const open = () => render(<MemoryRouter initialEntries={['/visit-stamp-qr?token=qr-1&accountId=acc-1']}><VisitStampQr /></MemoryRouter>);
const success = (wallet: typeof qrAddedWallet, awarded: number, extra: Record<string, unknown> = {}) =>
  ({ data: { status: 'success', card: sampleMilestoneCard, wallet, awarded, at: '2026-12-24T03:00:00Z', entryId: 'e-1', nextReward: null, ...extra } });
const pending = () => Object.assign(new Error('pending'), { code: 'operation_pending', body: { error: 'operation_pending', operationId: 'op-1' } });

it('たまった：案Aのカードを progress で描き、次のマスまでの数と「減りません」を出す', async () => {
  fx.redeemQr.mockResolvedValueOnce(success(qrAddedWallet, 1));
  open();
  expect(await screen.findByRole('heading', { name: '1 個たまりました' })).toBeTruthy();
  expect(screen.getByText('7 / 20')).toBeTruthy();
  expect(screen.getByText('あと3個で10個の特典')).toBeTruthy();
  expect(screen.getByText(MILESTONE_KEEPS_STAMPS)).toBeTruthy();
  expect(screen.queryByLabelText('届いた特典')).toBeNull();
  expect(screen.queryByText(MILESTONE_QR_NEW_CARD)).toBeNull();
});

it('特典に届いた：今回の押印で届いたマスだけを知らせる（前から届いていた5個は出さない）', async () => {
  fx.redeemQr.mockResolvedValueOnce(success(qrReachedWallet, 2));
  open();
  const box = await screen.findByLabelText('届いた特典');
  expect(box.textContent).toContain('10個の特典に届きました');
  expect(box.textContent).not.toContain('5個の特典');
  expect(box.textContent).toContain('カードの画面で選んで、店員に見せてください');
});

it('ゴールした：満杯の知らせを出し、次のマスの見出しは出さない', async () => {
  fx.redeemQr.mockResolvedValueOnce(success(fullWallet, 1));
  open();
  expect(await screen.findByLabelText(MILESTONE_FULL_TITLE)).toBeTruthy();
  expect(screen.getByLabelText('届いた特典').textContent).toContain('20個の特典に届きました');
  expect(screen.queryByText(/^あと\d+個で/)).toBeNull();
});

it('カードが埋まって次のカードへ：新しいカードの知らせと何枚目かを出す', async () => {
  fx.redeemQr.mockResolvedValueOnce(success(qrNewCardWallet, 1));
  open();
  expect(await screen.findByRole('note')).toBeTruthy();
  expect(screen.getByRole('note').textContent).toContain(MILESTONE_QR_NEW_CARD.replace(/\s/g, ''));
  expect(screen.getByText(MILESTONE_QR_PREVIOUS_NOTE)).toBeTruthy();
  expect(screen.getByText(/3枚目のカード/)).toBeTruthy();
});

it('同じ QR をもう一度：押印済みと出し、届いた・新しいカードの知らせは重ねない', async () => {
  fx.redeemQr.mockResolvedValueOnce(success(qrReachedWallet, 2, { alreadyCounted: true }));
  open();
  expect(await screen.findByRole('heading', { name: 'この来店は押印済みです' })).toBeTruthy();
  expect(screen.queryByLabelText('届いた特典')).toBeNull();
  expect(screen.getByText('10 / 20')).toBeTruthy();
});

it('期限切れ・使用済みは理由ごとの説明を出す', async () => {
  fx.redeemQr.mockResolvedValueOnce({ data: { status: 'invalid', reason: 'expired' } });
  open();
  expect(await screen.findByText('QR の期限が切れました。店員にもう一度出してもらってください。')).toBeTruthy();
  cleanup();
  fx.redeemQr.mockResolvedValueOnce({ data: { status: 'invalid', reason: 'used' } });
  open();
  expect(await screen.findByText('もう使われた QR です。店員にもう一度出してもらってください。')).toBeTruthy();
});

it('1日1回の待ち：案Aのカードは progress で描く', async () => {
  fx.redeemQr.mockResolvedValueOnce({ data: { status: 'limited', retryAt: '2099-10-20T01:00:00Z', dailyLimit: true, card: sampleMilestoneCard, wallet: qrAddedWallet } });
  open();
  expect(await screen.findByText('今日はもう押しました')).toBeTruthy();
  expect(screen.getByText('7 / 20')).toBeTruthy();
});

it('処理中：失敗の表示にせず、同じ読み取り依頼でもう一度確かめる。長く続けば店の人への案内を足す', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fx.redeemQr.mockRejectedValueOnce(pending()).mockResolvedValueOnce(success(qrAddedWallet, 1));
  open();
  expect(await screen.findByRole('heading', { name: MILESTONE_QR_PENDING_TITLE })).toBeTruthy();
  expect(screen.queryByText('読み込めませんでした')).toBeNull();
  expect(screen.queryByText(MILESTONE_PENDING_LONG)).toBeNull();
  // 画面のタイマーが動き始めてから時間を進める。
  await act(async () => {});
  await act(async () => { vi.advanceTimersByTime(61_000); });
  expect(screen.getByText(MILESTONE_PENDING_LONG)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
  expect(await screen.findByRole('heading', { name: '1 個たまりました' })).toBeTruthy();
  await waitFor(() => expect(fx.redeemQr).toHaveBeenCalledTimes(2));
  expect(fx.redeemQr.mock.calls[1]).toEqual(fx.redeemQr.mock.calls[0]);
});
