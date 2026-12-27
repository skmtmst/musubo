// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const fx = vi.hoisted(() => ({ cards: vi.fn(), card: vi.fn(), showReward: vi.fn(), useReward: vi.fn() }));
const mx = vi.hoisted(() => ({ issues: vi.fn() }));
vi.mock('../lib/api.js', () => ({
  api: { customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountId: 'acc-1', accountName: '見本 本店', botBasicId: '@x' } }),
  },
  visitStampsApi: fx,
  visitStampMilestoneApi: mx,
}));
vi.mock('@line/liff', () => ({ default: { closeWindow: vi.fn() } }));
import VisitStamps from './visit-stamps.js';
import { choiceWallet, legacyWallet, previousSampleCard, previousWallet, sampleMilestoneCard } from './visit-stamp-milestone-fixtures.js';
import { MILESTONE_LEGACY_TITLE, MILESTONE_NONE_YET, MILESTONE_PENDING, MILESTONE_PICK_FIRST, MILESTONE_SHOW, MILESTONE_USED_TITLE } from './visit-stamp-milestone.js';

/** 句読点ごとに分けて描いた文を、段落の全文で探す。 */
const wholeText = (text: string) => (_: string, el: Element | null) => el?.tagName === 'P' && el.textContent === text;

const pendingError = () => Object.assign(new Error('pending'), { body: { error: '処理中です', code: 'operation_pending' } });

beforeEach(() => {
  fx.cards.mockResolvedValue({ success: true, data: [{ card: sampleMilestoneCard, wallet: choiceWallet }] });
  fx.card.mockResolvedValue({ success: true, data: { card: sampleMilestoneCard, wallet: choiceWallet, entries: [] } });
  fx.showReward.mockResolvedValue({ success: true, data: { id: 'red-1', cardId: 'card-sample', rewardId: 'r10b', rewardName: 'ソフトドリンク2杯', stamps: 10, status: 'offered' } });
  fx.useReward.mockResolvedValue({ success: true, data: { id: 'red-1', status: 'used', staffId: 's-1', staffName: '田村' } });
  mx.issues.mockResolvedValue({ success: true, data: { items: [previousSampleCard], nextCursor: null } });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('来店スタンプ（紙のカードと同じ決まり）', () => {
  it('案Aのカードはマスごとの特典を出し、選ぶまで［見せる］は押せない形で理由を添える', async () => {
    render(<VisitStamps />);
    expect(await screen.findByText('12 / 20')).toBeTruthy();
    expect(screen.getByText(MILESTONE_PICK_FIRST)).toBeTruthy();
    expect((screen.getByRole('button', { name: MILESTONE_SHOW }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'ソフトドリンク2杯' }));
    const show = screen.getByRole('button', { name: MILESTONE_SHOW }) as HTMLButtonElement;
    expect(show.disabled).toBe(false);
    fireEvent.click(show);
    await waitFor(() => expect(fx.showReward).toHaveBeenCalledWith('acc-1', 'card-sample', 'r10b', expect.any(String), 'issued-2'));
  });

  it('使った後は「特典を使いました」とし、スタンプの数は画面で引かずにサーバーの値を出す', async () => {
    render(<VisitStamps />);
    fireEvent.click(await screen.findByRole('radio', { name: 'ソフトドリンク2杯' }));
    fireEvent.click(screen.getByRole('button', { name: MILESTONE_SHOW }));
    fireEvent.change(await screen.findByLabelText('店員の暗証番号（4桁）'), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
    expect(await screen.findByText(MILESTONE_USED_TITLE)).toBeTruthy();
    expect(screen.getByText('12 / 20')).toBeTruthy();
  });

  async function openShow() {
    render(<VisitStamps />);
    fireEvent.click(await screen.findByRole('radio', { name: 'ソフトドリンク2杯' }));
    fireEvent.click(screen.getByRole('button', { name: MILESTONE_SHOW }));
    const pin = await screen.findByLabelText('店員の暗証番号（4桁）') as HTMLInputElement;
    fireEvent.change(pin, { target: { value: '1234' } });
    return pin;
  }

  it('使えたら、カードの読み直しを待たずに「特典を使いました」を出し、読み直しの間も消さない', async () => {
    await openShow();
    let finish = (_: unknown) => {};
    fx.cards.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    fx.card.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
    expect(await screen.findByText(MILESTONE_USED_TITLE)).toBeTruthy();
    await waitFor(() => expect(fx.cards).toHaveBeenCalledTimes(2));
    expect(screen.getByText(MILESTONE_USED_TITLE)).toBeTruthy();
    finish({ success: true, data: [{ card: sampleMilestoneCard, wallet: { ...choiceWallet, progress: 13 } }] });
    expect(await screen.findByText('13 / 20')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'カードに戻る' }));
    expect(await screen.findByText('13 / 20')).toBeTruthy();
    expect(fx.cards).toHaveBeenCalledTimes(2);
  });

  it('裏の読み直しに失敗しても使えた画面は残り、カードに戻る時に読み直す', async () => {
    await openShow();
    fx.cards.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
    expect(await screen.findByText(MILESTONE_USED_TITLE)).toBeTruthy();
    await waitFor(() => expect(fx.cards).toHaveBeenCalledTimes(2));
    expect(screen.getByText(MILESTONE_USED_TITLE)).toBeTruthy();
    fx.cards.mockResolvedValue({ success: true, data: [{ card: sampleMilestoneCard, wallet: { ...choiceWallet, progress: 14 } }] });
    fireEvent.click(screen.getByRole('button', { name: 'カードに戻る' }));
    expect(await screen.findByText('14 / 20')).toBeTruthy();
    expect(fx.cards).toHaveBeenCalledTimes(3);
  });

  it('使用済みを送っている間は、進んでいる印を出して二度押しを止める', async () => {
    await openShow();
    fx.useReward.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
    const button = await screen.findByRole('button', { name: /使用済みにする/ }) as HTMLButtonElement;
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(fx.useReward).toHaveBeenCalledTimes(1);
  });

  it('キーボードで画面が縮んだら、4桁の枠を見える所へ送る', async () => {
    const viewport = new EventTarget();
    vi.stubGlobal('visualViewport', viewport);
    try {
      const pin = await openShow();
      const scroll = vi.fn();
      pin.closest('label')!.scrollIntoView = scroll;
      viewport.dispatchEvent(new Event('resize'));
      expect(scroll).not.toHaveBeenCalled();
      pin.focus();
      viewport.dispatchEvent(new Event('resize'));
      expect(scroll).toHaveBeenCalledWith({ block: 'center' });
    } finally { vi.unstubAllGlobals(); }
  });

  it('前のカードが21枚目より後まで続くときは最後まで読み、今のカードは前のカードに入れない', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ card: sampleMilestoneCard, wallet: previousWallet }] });
    mx.issues.mockResolvedValueOnce({ success: true, data: { items: [{ ...previousSampleCard, issuedCardId: 'issued-2' }], nextCursor: 'c2' } })
      .mockResolvedValueOnce({ success: true, data: { items: [previousSampleCard], nextCursor: null } });
    render(<VisitStamps />);
    expect(await screen.findByText('前のカードで使える特典 1件')).toBeTruthy();
    expect(mx.issues).toHaveBeenCalledTimes(2);
    expect(mx.issues).toHaveBeenLastCalledWith('acc-1', 'card-sample', 'c2');
  });

  it('使える特典が1つも無ければ［見せる］を出さず、たまったら使える旨だけを出す', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ card: sampleMilestoneCard, wallet: { ...previousWallet, previousCards: [], hasMorePreviousCards: false } }] });
    render(<VisitStamps />);
    expect(await screen.findByText(MILESTONE_NONE_YET)).toBeTruthy();
    expect(screen.queryByRole('button', { name: MILESTONE_SHOW })).toBeNull();
  });

  it('別の操作が進んでいる間はもう一度開くだけの画面にし、［もう一度開く］でカードを読み込む', async () => {
    fx.showReward.mockRejectedValueOnce(pendingError());
    render(<VisitStamps />);
    fireEvent.click(await screen.findByRole('radio', { name: 'ソフトドリンク2杯' }));
    fireEvent.click(screen.getByRole('button', { name: MILESTONE_SHOW }));
    expect(await screen.findByText(wholeText(MILESTONE_PENDING))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'もう一度開く' }));
    expect(await screen.findByText('12 / 20')).toBeTruthy();
    expect(fx.cards).toHaveBeenCalledTimes(2);
  });

  it('旧ルールのカードは、一覧の1件の latestRule が返らない間は案内を出さず、案Aと返ったときだけ出す', async () => {
    const legacyCard = { ...sampleMilestoneCard, rewardRule: 'balance' as const };
    fx.cards.mockResolvedValue({ success: true, data: [{ card: legacyCard, wallet: legacyWallet }] });
    const view = render(<VisitStamps />);
    expect(await screen.findByText('7 / 20')).toBeTruthy();
    expect(screen.queryByText(MILESTONE_LEGACY_TITLE)).toBeNull();
    view.unmount();
    fx.cards.mockResolvedValue({ success: true, data: [{ card: legacyCard, wallet: legacyWallet, latestRule: 'milestone' }] });
    render(<VisitStamps />);
    expect(await screen.findByText(MILESTONE_LEGACY_TITLE)).toBeTruthy();
  });
});
