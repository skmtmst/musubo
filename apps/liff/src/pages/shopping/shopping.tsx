import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LiffApiError } from '../../lib/api-error.js';
import liff from '../../lib/liff-runtime.js';
import { logFailure } from '../../lib/user-message.js';
import { shoppingApi, type Catalog } from './api.js';
import { deliveryErrors, EMPTY_DELIVERY, payTrip, tidyDelivery } from './delivery.js';
import { cartTotal, type CartLine, type Delivery, type OrderQuote, type PastOrder, type PlacedOrder, type ShopProduct, type ShopVariant } from './types.js';
import { Cart, Confirm, DeliveryForm, Done, Loading, Notice, OrderHistory, ProductDetail, ProductList } from './views.js';

type Screen = 'list' | 'detail' | 'cart' | 'form' | 'confirm' | 'done' | 'orders' | 'checking' | 'slow' | 'left' | 'failed' | 'closed' | 'loading';
const codeOf = (error: unknown): string => (error instanceof LiffApiError ? error.code ?? '' : '');
const POLL_MS = 3000;
const SLOW_MS = 30_000;
const NO_SHIPPING = 'このお届け先には送れません。お届け先を変えるか、お店にお問い合わせください。';
const PAY_FAILED = 'お支払いの画面を開けませんでした。もう一度押してください。';

/** 買えなくなった物を外し、足りない物の数を減らす。何を変えたかをお客さまに伝える。 */
async function settleCart(lines: CartLine[]): Promise<{ lines: CartLine[]; notice: string }> {
  const notes: string[] = [];
  let current = lines;
  for (const line of lines) {
    const left = line.variant.available ? line.variant.left ?? line.quantity : 0;
    if (left >= line.quantity) continue;
    current = (await shoppingApi.setCart(line.variant.id, left, false)).lines;
    notes.push(left ? `${line.product.name} は残り${left}点のため、数を減らしました。` : `${line.product.name} は売り切れたため、カートから外しました。`);
  }
  return { lines: current, notice: notes.join('\n') };
}

export default function Shopping() {
  const [search, setSearch] = useSearchParams();
  const [screen, setScreen] = useState<Screen>('loading');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [collection, setCollection] = useState('');
  const [lines, setLines] = useState<CartLine[]>([]);
  const [saved, setSaved] = useState<Delivery | null>(null);
  const [delivery, setDelivery] = useState<Delivery>(EMPTY_DELIVERY);
  const [remember, setRemember] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<keyof Delivery, string>>>({});
  const [message, setMessage] = useState('');
  const [quote, setQuote] = useState<OrderQuote | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<{ product: ShopProduct; variant: ShopVariant; quantity: number } | null>(null);
  const [order, setOrder] = useState<PlacedOrder | null>(null);
  const [orders, setOrders] = useState<PastOrder[] | null>(null);
  const [ordersFailed, setOrdersFailed] = useState(false);
  const [shopName, setShopName] = useState('');
  const load = useRef(0);
  const cartWork = useRef<Promise<unknown>>(Promise.resolve());
  const cartWaiting = useRef(0);
  const listScroll = useRef(0);
  const storeName = catalog?.storeName ?? shopName;

  const show = useCallback((next: Screen, text = '') => {
    setMessage(text);
    setScreen((current) => { if (current === 'list') listScroll.current = window.scrollY; return next; });
  }, []);
  // 一覧へ戻った時だけ、見ていた所から続ける。ほかの画面は上から出す。
  useEffect(() => { window.scrollTo(0, screen === 'list' ? listScroll.current : 0); }, [screen]);

  /** 商品を読む。続きがある時は、残りも順に読み足す。 */
  const loadCatalog = useCallback(async (id: string) => {
    const turn = ++load.current;
    const first = await shoppingApi.catalog(id, null);
    if (turn !== load.current) return;
    setCatalog((current) => ({ ...first, collections: current && id ? current.collections : first.collections }));
    let { next } = first;
    for (let page = 0; next && page < 20; page++) {
      const more = await shoppingApi.catalog(id, next).catch(() => null);
      if (!more || turn !== load.current) return;
      setCatalog((current) => current && { ...current, products: [...current.products, ...more.products] });
      next = more.next;
    }
  }, []);

  const open = useCallback(async () => {
    setScreen('loading');
    try {
      const [, cart] = await Promise.all([loadCatalog(''), shoppingApi.cart()]);
      setLines(cart.lines);
      setSaved(cart.delivery);
      setDelivery((current) => (current === EMPTY_DELIVERY && cart.delivery ? cart.delivery : current));
      setRemember(cart.delivery !== null);
      return true;
    } catch (error) {
      const closed = codeOf(error) === 'closed';
      if (!closed) logFailure('shopping_open_failed', error);
      setScreen(closed ? 'closed' : 'failed');
      return false;
    }
  }, [loadCatalog]);

  /** 支払いの画面から戻った時。注文が届いていれば完了、支払わずに戻った時はその案内へ。 */
  const [paying, setPaying] = useState<{ attempt: string; since: number } | null>(null);
  const resume = useCallback(async (paid: string | null) => {
    const trip = payTrip.read();
    // ［LINEに戻る］から来た時は、スマホの控えが消えていても、行き先に付いた支払いの回で確かめられる。
    const attempt = paid ?? trip?.attempt;
    if (!attempt) return false;
    setBusy(false);
    if (trip) setDelivery(trip.delivery);
    const found = await shoppingApi.result(attempt).catch(() => null);
    if (found) { if (!paid || trip?.attempt === paid) { payTrip.clear(); setLines([]); } setOrder(found); show('done'); }
    else if (paid) { setPaying({ attempt, since: Date.now() }); show('checking'); }
    else { setPaying({ attempt, since: Date.now() }); show('left'); }
    return true;
  }, [show]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const value = search.get('paid');
    const paid = value && /^[0-9a-f]{32}$/.test(value) ? value : null;
    if (value !== null) { const next = new URLSearchParams(search); next.delete('paid'); setSearch(next, { replace: true }); }
    void open().then(async (ready) => {
      if (ready) { if (!await resume(paid)) show('list'); return; }
      // 支払いの間にお店が公開を止めても、受け付けた注文は見せる。
      const found = paid && await shoppingApi.result(paid).catch(() => null);
      if (found) { payTrip.clear(); setOrder(found); show('done'); }
    });
  }, [open, resume, search, setSearch, show]);
  // スマホの「戻る」で、前の画面がそのまま出てきた時も確かめ直す。
  useEffect(() => {
    const back = (event: PageTransitionEvent) => { if (event.persisted) void resume(null); };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, [resume]);

  // 知らせが届くまで待つ。支払わずに戻ったように見えても、遅れて届いたら完了に変える。
  const waiting = screen === 'checking' || screen === 'slow' || screen === 'left';
  useEffect(() => {
    if (!waiting || !paying) return;
    const timer = setInterval(() => {
      void shoppingApi.result(paying.attempt).then((found) => {
        if (found) { payTrip.clear(); setPaying(null); setLines([]); setOrder(found); show('done'); }
        else if (screen === 'checking' && Date.now() - paying.since >= SLOW_MS) show('slow');
      }).catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, paying, screen, show]);

  const reloadCart = useCallback(async (fallback: string) => {
    try {
      const settled = await settleCart((await shoppingApi.cart()).lines);
      setLines(settled.lines);
      show('cart', settled.notice || fallback);
    } catch { show('cart', '通信できませんでした。もう一度お試しください。'); }
  }, [show]);

  /** 続けて押しても順番に送る。画面はすぐに変え、最後の答えでそろえる。 */
  const changeCart = (index: number, quantity: number) => {
    const line = lines[index]!;
    setLines(lines.flatMap((item, at) => (at !== index ? [item] : quantity ? [{ ...item, quantity }] : [])));
    cartWaiting.current += 1;
    cartWork.current = cartWork.current.then(() => shoppingApi.setCart(line.variant.id, quantity, false)).then((result) => {
      cartWaiting.current -= 1;
      if (!cartWaiting.current) setLines(result.lines);
    }).catch(() => { cartWaiting.current -= 1; return reloadCart('カートを更新できませんでした。もう一度お試しください。'); });
  };

  const addToCart = async () => {
    if (!detail || busy) return;
    setBusy(true);
    try {
      setLines((await shoppingApi.setCart(detail.variant.id, detail.quantity, true)).lines);
      show('list');
    } catch (error) {
      setMessage(codeOf(error) === 'cart_full' ? 'カートに入れられるのは30種類までです。' : 'カートに入れられませんでした。もう一度押してください。');
    } finally { setBusy(false); }
  };

  /** 送料まで入った合計を出す。届け先・カートの直しが要る時は、その画面へ戻す。 */
  const toConfirm = async (target: Delivery, choice?: boolean) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await cartWork.current;
      setQuote(await shoppingApi.quote(target, choice));
      setBlocked(false);
      if (choice !== undefined) setSaved(choice ? target : null);
      show('confirm');
    } catch (error) {
      const code = codeOf(error);
      if (code === 'no_shipping') {
        setQuote({ lines, subtotal: cartTotal(lines), shipping: 0, shippingName: '', total: cartTotal(lines), legalUrl: null });
        setBlocked(true);
        show('confirm', NO_SHIPPING);
      } else if (code === 'cart_changed' || code === 'cart_empty') await reloadCart('カートの中身が変わりました。ご確認ください。');
      else if (code === 'invalid_delivery') show('form', 'お届け先を確かめてください。');
      else if (code === 'closed') show('closed');
      else setMessage('送料を確かめられませんでした。もう一度押してください。');
    } finally { setBusy(false); }
  };

  const submitDelivery = () => {
    const tidy = tidyDelivery(delivery);
    const wrong = deliveryErrors(tidy);
    setErrors(wrong);
    if (Object.keys(wrong).length) { requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()); return; }
    setDelivery(tidy);
    void toConfirm(tidy, remember);
  };

  const pay = async (total: number) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const { checkoutUrl, attempt } = await shoppingApi.checkout(delivery, total);
      payTrip.write({ attempt, delivery, total });
      window.location.assign(checkoutUrl);
      // 画面が切り替わるまで、ボタンは回したままにする。
    } catch (error) {
      setBusy(false);
      const code = codeOf(error);
      if (code === 'price_changed') await toConfirmAgain();
      else if (code === 'cart_changed' || code === 'cart_empty') await reloadCart('カートの中身が変わりました。ご確認ください。');
      else if (code === 'no_shipping') await toConfirm(delivery);
      else if (code === 'closed') show('closed');
      else setMessage(PAY_FAILED);
    }
  };
  const toConfirmAgain = async () => {
    try { setQuote(await shoppingApi.quote(delivery)); show('confirm', '合計が変わりました。もう一度ご確認ください。'); } catch { setMessage(PAY_FAILED); }
  };

  const openOrders = async () => {
    setOrders(null);
    setOrdersFailed(false);
    show('orders');
    try { const result = await shoppingApi.orders(); setShopName(result.storeName); setOrders(result.orders); } catch (error) { logFailure('shopping_orders_failed', error); setOrdersFailed(true); }
  };
  const pickCollection = async (id: string) => {
    const before = collection;
    setCollection(id);
    try { await loadCatalog(id); } catch { setCollection(before); show('failed'); }
  };
  const backToList = () => { setPaying(null); show(catalog ? 'list' : 'closed'); };
  const reopen = () => { setCollection(''); void open().then((ready) => { if (ready) show('list'); }); };
  const openLink = (url: string) => { if (url) liff.openWindow({ url, external: true }); };
  const close = () => liff.closeWindow();

  switch (screen) {
    case 'loading': return <Loading storeName={storeName} />;
    case 'detail': return detail && <ProductDetail storeName={storeName} {...detail} taxesIncluded={catalog?.taxesIncluded} busy={busy} error={message} onVariant={(variant) => setDetail({ ...detail, variant, quantity: 1 })} onQuantity={(quantity) => setDetail({ ...detail, quantity })} onAdd={() => void addToCart()} onBack={() => show('list')} />;
    case 'cart': return <Cart storeName={storeName} lines={lines} notice={message} busy={busy} savedDelivery={saved !== null} onQuantity={changeCart} onRemove={(index) => changeCart(index, 0)} onNext={() => { if (saved) void toConfirm(delivery); else show('form'); }} onBack={() => show('list')} />;
    case 'form': return <DeliveryForm storeName={storeName} value={delivery} errors={errors} error={message} busy={busy} remember={remember} saved={saved !== null} onRemember={setRemember} onChange={setDelivery} onNext={submitDelivery} onBack={() => show('cart')} />;
    case 'confirm': return quote && <Confirm storeName={storeName} order={quote} delivery={delivery} taxesIncluded={catalog?.taxesIncluded || quote.taxInTotal} saved={saved !== null} busy={busy} blocked={blocked} error={message} legalUrl={quote.legalUrl} onContact={close} onPay={() => void pay(quote.total)} onEdit={() => show('form')} onBack={() => show(saved ? 'cart' : 'form')} />;
    case 'done': return order && <Done storeName={storeName} order={order} onShop={backToList} onClose={close} />;
    case 'orders': return <OrderHistory storeName={storeName} orders={orders} failed={ordersFailed} onBack={() => (catalog ? show('list') : show('closed'))} onOpen={openLink} onReload={() => void openOrders()} />;
    case 'checking': case 'slow': return <Notice storeName={storeName} kind={screen} onAction={close} />;
    case 'left': return <Notice storeName={storeName} kind="left" onAction={() => { const trip = payTrip.read(); void (trip ? pay(trip.total) : toConfirm(delivery)); }} busy={busy} error={message} onCart={() => { payTrip.clear(); setPaying(null); show('cart'); }} />;
    case 'closed': return <Notice storeName={storeName} kind="closed" onAction={close} onOrders={() => void openOrders()} />;
    case 'failed': return <Notice storeName={storeName} kind="failed" onAction={reopen} />;
    default: return <ProductList storeName={storeName} collections={catalog?.collections ?? []} selected={collection} products={catalog?.products ?? []} cart={lines} onCollection={(id) => void pickCollection(id)} onOrders={() => void openOrders()} onCart={() => void reloadCart('')}
      onOpen={(product) => { setDetail({ product, variant: product.variants.find((item) => item.available) ?? product.variants[0]!, quantity: 1 }); show('detail'); }} />;
  }
}
