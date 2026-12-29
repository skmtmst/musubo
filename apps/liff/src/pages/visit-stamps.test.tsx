// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const fx = vi.hoisted(() => ({ cards: vi.fn(), card: vi.fn(), showReward: vi.fn(), useReward: vi.fn(), requestPaper: vi.fn(), paperRequests: vi.fn(), uploadPaperPhoto: vi.fn() }));
vi.mock('../lib/api.js', () => ({
  api: { customerLook: vi.fn().mockResolvedValue({success:true,data:{settings:{liff_theme:"line"}}}),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountId: 'acc-1', accountName: '然 - NEN - 銀座店', botBasicId: '@x' } }),
    bookingSettings: vi.fn().mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60 }),
  },
  visitStampsApi: fx,
}));
vi.mock('@line/liff', () => ({ default: { closeWindow: vi.fn() } }));
import VisitStamps, { cardState } from './visit-stamps.js';

const card = {
  id: 'c1', name: '然 来店スタンプカード', accountIds: ['acc-1'], active: true, version: 1, expectedVersion: 1,
  settings: {
    mode: 'visit' as const, amountUnit: 1000, maxPerVisit: 3, firstVisitBonus: 0, expiryMonths: 6, timezone: 'Asia/Tokyo',
    multipliers: [], rankMultipliers: [], rewards: [{ id: 'r10', name: 'デザート 1品', stamps: 10 }, { id: 'r5', name: 'ドリンク 1杯', stamps: 5 }],
  },
};
const wallet = (balance: number) => ({ cardId: 'c1', friendId: 'f1', balance, earnedTotal: balance, expiresAt: '2026-07-13T03:00:00.000Z' });

beforeEach(() => {
  fx.cards.mockResolvedValue({ success: true, data: [{ card, wallet: wallet(6) }] });
  fx.card.mockResolvedValue({ success: true, data: { card, wallet: wallet(1), entries: [] } });
  fx.showReward.mockResolvedValue({ success: true, data: { id: 'red-1', cardId: 'c1', rewardId: 'r5', rewardName: 'ドリンク 1杯', stamps: 5, status: 'offered' } });
  fx.useReward.mockResolvedValue({ success: true, data: { id: 'red-1', status: 'used', staffId: 's-1', staffName: '田村' } });
  fx.paperRequests.mockResolvedValue({ success: true, data: [] });
  fx.uploadPaperPhoto.mockResolvedValue({ success: true, data: { id: 'ph-1', photoUrl: 'https://api.example/api/liff/visit-stamps/paper-photos/ph-1', contentType: 'image/jpeg', size: 1000 } });
  fx.requestPaper.mockResolvedValue({ success: true, data: { id: 'p-1', status: 'pending' } });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); window.history.replaceState(null, '', '/'); });

describe('来店スタンプ（お客さまの LIFF）', () => {
  it.each([['?page=visit-stamps&card=gold', '選んだカード'], ['?page=visit-stamps', '然 来店スタンプカード']])('URLのカード指定あり・なしで既存画面を開く: %s', async (search, name) => {
    window.history.replaceState(null, '', `/${search}`);
    fx.cards.mockResolvedValue({ success: true, data: [{ card, wallet: wallet(6) }, { card: { ...card, id: 'gold', name: '選んだカード' }, wallet: { ...wallet(2), cardId: 'gold' } }] });
    render(<VisitStamps />); expect(await screen.findByText(name)).toBeTruthy();
  });
  it.each(['other-shop-card', 'missing-card'])('別店舗・存在しないカード指定は通常の表示に戻る: %s', async (id) => {
    window.history.replaceState(null, '', `/?page=visit-stamps&card=${id}`);
    render(<VisitStamps />);
    expect(await screen.findByText('然 来店スタンプカード')).toBeTruthy();
    expect(fx.cards).toHaveBeenCalledWith('acc-1');
    expect(fx.card).not.toHaveBeenCalled();
  });
  it('ページを開き直すと、ゴールで受け取った次のカードを表示する', async () => {
    const previous = { ...card, settings: { ...card.settings, completion: 'next_card' as const, nextCardId: 'gold' } };
    const next = { ...card, id: 'gold', name: 'ゴールドカード' };
    fx.cards.mockResolvedValue({ success: true, data: [{ card: previous, wallet: wallet(0) }, { card: next, wallet: { ...wallet(2), cardId: 'gold' } }] });
    render(<VisitStamps />);
    expect(await screen.findByText('ゴールドカード')).toBeTruthy();
    expect(screen.getByText('2 / 10')).toBeTruthy();
  });
  it('使い方の説明・背景画像・最初の来店からの期限を表示する', async () => {
    const configured = { ...card, settings: { ...card.settings, instructions: '1回で1個\n特典をお店で使えます', expiryBasis: 'first_visit' as const, backgroundColor: '#7b4a2e', backgroundImageUrl: 'https://example.test/card.png' } };
    fx.cards.mockResolvedValue({ success: true, data: [{ card: configured, wallet: wallet(3) }] });
    render(<VisitStamps />);
    expect(await screen.findByText('1回で1個 特典をお店で使えます')).toBeTruthy();
    expect(screen.getByText(/最初の来店から/)).toBeTruthy();
    expect(document.querySelector('img[src="https://example.test/card.png"]')).toBeTruthy();
  });
  it('いま使える特典と次の目標（特典は個数の順）', () => {
    const s = cardState(card, 6);
    expect(s.best?.name).toBe('ドリンク 1杯');
    expect(s.next?.name).toBe('デザート 1品');
    expect(cardState(card, 3).best).toBeNull();
  });

  it('店員に見せる → 店員が4桁を打つと使用済みになり、残りを読み直して出す', async () => {
    render(<VisitStamps />);
    expect(await screen.findByText('6 / 10')).toBeTruthy();
    expect(screen.getByText('あと 4個でデザート 1品')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '店員に見せる' }));
    await waitFor(() => expect(fx.showReward).toHaveBeenCalledWith('acc-1', 'c1', 'r5', expect.any(String)));
    expect(await screen.findByText('お客さまご自身では使用済みにできません')).toBeTruthy();
    // 4桁がそろうまでは送らない（お客さまだけでは使用済みにできない）
    fireEvent.change(screen.getByLabelText('店員の暗証番号（4桁）'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
    expect(fx.useReward).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('店員の暗証番号（4桁）'), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
    /* 店員は選ばない。暗証番号だけを送る。 */
    await waitFor(() => expect(fx.useReward).toHaveBeenCalledWith('acc-1', 'red-1', '1234'));
    expect(await screen.findByText('使用済み')).toBeTruthy();
    expect(screen.getByText('残り 1個（次はドリンク 1杯）')).toBeTruthy();
    /* 使った店員の名前（ の「担当」）。 */
    expect(screen.getByText('担当')).toBeTruthy();
    expect(screen.getByText('田村')).toBeTruthy();
  });

  it('続けて2回使っても、遅れて届いた1回目の残りで上書きしない', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ card, wallet: wallet(12) }] });
    const replies: Array<(value: unknown) => void> = [];
    fx.card.mockImplementation(() => new Promise((resolve) => { replies.push(resolve); }));
    const use = async () => {
      fireEvent.click(await screen.findByRole('button', { name: '店員に見せる' }));
      fireEvent.change(await screen.findByLabelText('店員の暗証番号（4桁）'), { target: { value: '1234' } });
      fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
      expect(await screen.findByText('確認しています…')).toBeTruthy();
    };
    render(<VisitStamps />);
    await use();
    fx.cards.mockResolvedValue({ success: true, data: [{ card, wallet: wallet(7) }] });
    fireEvent.click(screen.getByRole('button', { name: 'カードに戻る' }));
    expect(await screen.findByText('7 / 10')).toBeTruthy();
    await use();
    replies[1]({ success: true, data: { card, wallet: wallet(2), entries: [] } });
    expect(await screen.findByText(/残り 2個/)).toBeTruthy();
    await act(async () => { replies[0]({ success: true, data: { card, wallet: wallet(7), entries: [] } }); });
    expect(screen.getByText(/残り 2個/)).toBeTruthy();
  });

  it('暗証番号が違うと、店の理由を出して番号を消す（使用済みにしない）', async () => {
    fx.useReward.mockRejectedValue(Object.assign(new Error('API 403'), { status: 403, body: { success: false, error: '暗証番号が違います' } }));
    render(<VisitStamps />);
    fireEvent.click(await screen.findByRole('button', { name: '店員に見せる' }));
    await screen.findByText('お客さまご自身では使用済みにできません');
    fireEvent.change(screen.getByLabelText('店員の暗証番号（4桁）'), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
    expect(await screen.findByText('暗証番号が違います')).toBeTruthy();
    expect(screen.queryByText('使用済み')).toBeNull();
  });

  it('特典がまだ無いときは「店員に見せる」を出さない', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ card, wallet: wallet(2) }] });
    render(<VisitStamps />);
    expect(await screen.findByText('あと 3個でドリンク 1杯')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '店員に見せる' })).toBeNull();
  });

  it('紙のカードは店で手入力だけ。LINE から写真で申請する入口と申請の読み込みは無い', async () => {
    render(<VisitStamps />);
    expect(await screen.findByText('然 来店スタンプカード')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '紙のカードを移す' })).toBeNull();
    expect(fx.paperRequests).not.toHaveBeenCalled();
  });

  it('紙のカードの移行で「LINE でお知らせします」と出すのは awardNotificationEnabled が true の時だけ（false・値なしでは出さない）', async () => {
    // 1. 値が無い時
    fx.cards.mockResolvedValueOnce({ success: true, data: [{ card, wallet: wallet(6) }] });
    const missingView = render(<VisitStamps />);
    expect(await screen.findByText('紙のカードの移行は、お店で店員にお見せください。')).toBeTruthy();
    expect(screen.queryByText(/LINE でお知らせします/)).toBeNull();
    missingView.unmount();

    // 2. false の時
    fx.cards.mockResolvedValueOnce({ success: true, awardNotificationEnabled: false, data: [{ card, wallet: wallet(6) }] });
    const offView = render(<VisitStamps />);
    expect(await screen.findByText('紙のカードの移行は、お店で店員にお見せください。')).toBeTruthy();
    expect(screen.queryByText(/LINE でお知らせします/)).toBeNull();
    offView.unmount();

    // 3. true の時
    fx.cards.mockResolvedValueOnce({ success: true, awardNotificationEnabled: true, data: [{ card, wallet: wallet(6) }] });
    render(<VisitStamps />);
    expect(await screen.findByText('紙のカードの移行は、お店で店員にお見せください。カードに足したら LINE でお知らせします。')).toBeTruthy();
  });
});

it('カードを開いた時点で倍率と初回ボーナスを知らせる', async () => {
  const configured = { ...card, settings: { ...card.settings, firstVisitBonus: 2, multipliers: [{ name: '週末', multiplier: 2, weekdays: [0, 6] }] } };
  fx.cards.mockResolvedValue({ success: true, data: [{ card: configured, wallet: wallet(3) }] });
  render(<VisitStamps />);
  expect(await screen.findByText('初回の来店は2個追加')).toBeTruthy();
  expect(screen.getByText('週末：2倍（日・土曜日）')).toBeTruthy();
});
