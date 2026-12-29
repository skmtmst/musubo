// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiffApiError } from '../../lib/api-error.js';
import type { CartLine, Delivery, PastOrder, PlacedOrder, ShopProduct } from './types.js';

const server = vi.hoisted(() => ({ catalog: vi.fn(), cart: vi.fn(), setCart: vi.fn(), quote: vi.fn(), checkout: vi.fn(), result: vi.fn(), orders: vi.fn() }));
const liff = vi.hoisted(() => ({ closeWindow: vi.fn(), openWindow: vi.fn() }));
vi.mock('./api.js', () => ({ shoppingApi: server }));
vi.mock('../../lib/liff-runtime.js', () => ({ default: liff }));
vi.mock('../../lib/user-message.js', async (original) => ({ ...await original<object>(), logFailure: vi.fn() }));
import Shopping from './shopping.js';
import { payTrip } from './delivery.js';

const variant = (id: string, extra: object = {}) => ({ id, label: '', price: 800, compareAt: null, available: true, left: null, ...extra });
const soap: ShopProduct = { id: 'p1', name: '見本の石けん', description: '', images: [], collection: '', variants: [variant('v1')] };
const line = (quantity: number, extra: object = {}): CartLine => ({ product: soap, variant: variant('v1', extra), quantity });
const home: Delivery = { lastName: '見本', firstName: '花子', phone: '03-1234-5678', email: 'mihon@example.com', postalCode: '150-0001', prefecture: '東京都', city: '渋谷区', addressLine1: '神宮前1-1-1', addressLine2: '' };
const quote = (lines: CartLine[]) => ({ lines, subtotal: 1600, shipping: 870, shippingName: '通常配送', total: 2470, legalUrl: 'https://shop.example/legal' });
const placed: PlacedOrder = { number: '#1001', waiting: false, lines: [{ name: '見本の石けん', quantity: 2, amount: 1600 }], subtotal: 1600, shipping: 870, shippingName: '通常配送', total: 2470 };
const fail = (error: string, status = 409) => new LiffApiError(status, { success: false, error });
const assign = vi.fn();
const open = (search = '') => render(<MemoryRouter initialEntries={[`/shopping${search}`]}><Shopping /></MemoryRouter>);
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }));

beforeEach(() => {
  sessionStorage.clear();
  server.catalog.mockResolvedValue({ storeName: '見本の店', taxesIncluded: true, collections: [{ id: 'c1', name: 'ギフト' }], products: [soap], next: null });
  server.cart.mockResolvedValue({ lines: [], delivery: null });
  server.result.mockResolvedValue(null);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.spyOn(window.location, 'assign').mockImplementation(assign);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const mock of [...Object.values(server), ...Object.values(liff), assign]) mock.mockReset(); });

describe('ショッピングの流れ', () => {
  it('はじめての人は、商品 → カート → お届け先 → 確認 → 支払いの画面へ進む', async () => {
    server.setCart.mockResolvedValue({ lines: [line(1)] });
    server.quote.mockImplementation(async () => quote([line(1)]));
    server.checkout.mockResolvedValue({ checkoutUrl: 'https://shop.example/checkouts/x', attempt: 'try' });
    open();
    await press(/見本の石けん/);
    await press(/カートに入れる/);
    expect(server.setCart).toHaveBeenCalledWith('v1', 1, true);
    server.cart.mockResolvedValue({ lines: [line(1)], delivery: null });
    await press(/カートを見る/);
    await press('お届け先へ進む');
    await press('内容を確かめる');
    expect(await screen.findByText('姓を入れてください')).toBeTruthy();
    expect(server.quote).not.toHaveBeenCalled();
    for (const [label, value] of [['姓', home.lastName], ['名', home.firstName], ['郵便番号', '１５００００１'], ['都道府県', home.prefecture], ['市区町村', home.city], ['番地', home.addressLine1], ['電話番号', home.phone], ['メールアドレス', home.email]] as const) {
      fireEvent.change(screen.getAllByLabelText(new RegExp(`^${label}`))[0]!, { target: { value } });
    }
    await press('内容を確かめる');
    await waitFor(() => expect(server.quote).toHaveBeenCalledWith(home, false));
    await press('お支払いへ進む（2,470円）');
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://shop.example/checkouts/x'));
    expect(payTrip.read()).toMatchObject({ attempt: 'try', total: 2470 });
  });

  it('保存した人は、お届け先を飛ばして確認へ進む', async () => {
    server.cart.mockResolvedValue({ lines: [line(2)], delivery: home });
    server.quote.mockResolvedValue(quote([line(2)]));
    open();
    await press(/カートを見る/);
    await press('ご注文の確認へ進む');
    expect(await screen.findByText('保存した内容')).toBeTruthy();
    // 保存した内容をそのまま使う時は、保存の選び直しを送らない。
    expect(server.quote).toHaveBeenCalledWith(home, undefined);
  });

  it('「次回から入力を省く」を外して進むと、保存を消すように頼む', async () => {
    server.cart.mockResolvedValue({ lines: [line(2)], delivery: home });
    server.quote.mockResolvedValue(quote([line(2)]));
    open();
    await press(/カートを見る/);
    await press('ご注文の確認へ進む');
    await press('変更する');
    fireEvent.click(await screen.findByRole('checkbox'));
    expect(screen.getByText('進むと、保存したお届け先を消します。')).toBeTruthy();
    await press('内容を確かめる');
    await waitFor(() => expect(server.quote).toHaveBeenLastCalledWith(home, false));
  });

  it('種類を押すと、その種類の商品を読み、ほかの種類も選べるまま残る', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: 'ギフト' }));
    await waitFor(() => expect(server.catalog).toHaveBeenLastCalledWith('c1', null));
    expect(screen.getByRole('radio', { name: 'すべて' })).toBeTruthy();
  });

  it('売り切れた物はカートから外し、足りない物は数を減らして知らせる', async () => {
    server.cart.mockResolvedValue({ lines: [line(5, { left: 2 })], delivery: null });
    server.setCart.mockResolvedValue({ lines: [line(2, { left: 2 })] });
    open();
    await press(/カートを見る/);
    expect(await screen.findByText('見本の石けん は残り2点のため、数を減らしました。')).toBeTruthy();
    expect(server.setCart).toHaveBeenCalledWith('v1', 2, false);
  });

  it('送れない地域では支払いへ進めず、合計が変わったら確かめ直してもらう', async () => {
    server.cart.mockResolvedValue({ lines: [line(2)], delivery: home });
    server.quote.mockRejectedValueOnce(fail('no_shipping')).mockResolvedValueOnce(quote([line(2)])).mockResolvedValue({ ...quote([line(2)]), total: 3000 });
    server.checkout.mockRejectedValue(fail('price_changed'));
    open();
    await press(/カートを見る/);
    await press('ご注文の確認へ進む');
    expect(await screen.findByText(/このお届け先には送れません/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /お支払いへ進む/ })).toBeNull();
    await press('お届け先を変更する');
    await press('内容を確かめる');
    await press('お支払いへ進む（2,470円）');
    expect(await screen.findByText('合計が変わりました。もう一度ご確認ください。')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'お支払いへ進む（3,000円）' })).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('支払いの画面から戻った時', () => {
  const PAID = 'a'.repeat(32);
  beforeEach(() => { payTrip.write({ attempt: 'try', delivery: home, total: 2470 }); });

  it('注文が届いていれば、完了を出して、戻るための控えを消す', async () => {
    payTrip.write({ attempt: PAID, delivery: home, total: 2470 });
    server.result.mockResolvedValue(placed);
    open(`?paid=${PAID}`);
    expect(await screen.findByText('ご注文ありがとうございます')).toBeTruthy();
    expect(screen.getByText(/#1001/)).toBeTruthy();
    expect(payTrip.read()).toBeNull();
  });

  it('前の注文のリンクを開いても、今のカートと支払いの控えは消さない', async () => {
    server.result.mockResolvedValue(placed);
    open(`?paid=${PAID}`);
    expect(await screen.findByText('ご注文ありがとうございます')).toBeTruthy();
    expect(payTrip.read()).toMatchObject({ attempt: 'try' });
  });

  it('支払いの間に公開が止まっても、受け付けた注文は見せる', async () => {
    server.catalog.mockRejectedValue(Object.assign(new Error('closed'), { code: 'closed' }));
    server.result.mockResolvedValue(placed);
    open(`?paid=${PAID}`);
    expect(await screen.findByText('ご注文ありがとうございます')).toBeTruthy();
  });

  it('スマホの控えが消えていても、行き先に付いた支払いの回で完了を出す', async () => {
    payTrip.clear();
    server.result.mockResolvedValue(placed);
    open(`?paid=${PAID}`);
    expect(await screen.findByText('ご注文ありがとうございます')).toBeTruthy();
    expect(server.result).toHaveBeenCalledWith(PAID);
  });

  it('後払いの注文は「受け付けました」と出す', async () => {
    server.result.mockResolvedValue({ ...placed, waiting: true });
    open(`?paid=${PAID}`);
    expect(await screen.findByText('ご注文を受け付けました')).toBeTruthy();
  });

  it('届くまで待ち、30秒たったら二重に払わないように伝え、遅れて届いたら完了にする', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open(`?paid=${PAID}`);
    expect(await screen.findByText('お支払いを確かめています')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(34_000);
    expect(await screen.findByText(/もう一度お支払いをしないでください/)).toBeTruthy();
    server.result.mockResolvedValue(placed);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await screen.findByText('ご注文ありがとうございます')).toBeTruthy();
  });

  it('支払わずに戻った人は、同じ内容で支払いへ戻るか、カートを見られる', async () => {
    server.cart.mockResolvedValue({ lines: [line(2)], delivery: null });
    server.checkout.mockResolvedValue({ checkoutUrl: 'https://shop.example/checkouts/y', attempt: 'again' });
    open();
    expect(await screen.findByText('お支払いは終わっていません')).toBeTruthy();
    await press('お支払いへ戻る');
    await waitFor(() => expect(server.checkout).toHaveBeenCalledWith(home, 2470));
    expect(assign).toHaveBeenCalledWith('https://shop.example/checkouts/y');
  });
});

describe('注文履歴と、使えない時', () => {
  const past = (state: PastOrder['state'], trackingUrl: string | null = null): PastOrder => ({ id: state, number: '#1', date: '12/26', state, items: [{ name: '見本の石けん', quantity: 1, image: null }], total: 800, statusUrl: 'https://shop.example/o/1', trackingUrl });

  it('発送した注文は配送状況を、ほかは注文のページを開く', async () => {
    server.orders.mockResolvedValue({ storeName: '見本の店', orders: [past('shipped', 'https://track.example/1'), past('awaiting_payment')] });
    open();
    await press('注文履歴');
    await press('配送状況を見る');
    await press('注文のページを見る');
    expect(liff.openWindow.mock.calls.map(([input]) => (input as { url: string }).url)).toEqual(['https://track.example/1', 'https://shop.example/o/1']);
  });

  it('公開を止めている間も、これまでの注文は見られる', async () => {
    server.catalog.mockRejectedValue(fail('closed', 404));
    server.orders.mockResolvedValue({ storeName: '見本の店', orders: [] });
    open();
    expect(await screen.findByText('ただいま準備中です')).toBeTruthy();
    await press('注文履歴');
    expect(await screen.findByText('注文はまだありません')).toBeTruthy();
  });

  it('読めなかった時は、もう一度読み込める', async () => {
    server.catalog.mockRejectedValueOnce(new Error('offline'));
    open();
    await press('もう一度読み込む');
    expect(await screen.findByText('見本の石けん')).toBeTruthy();
  });
});
