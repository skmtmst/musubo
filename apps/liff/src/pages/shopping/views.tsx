import { useRef, useState, type ReactNode } from 'react';
import { AddressFields } from '../../components/form-address-fields.js';
import { ChoiceInput, FieldError, LiffFieldLabel, TextInput } from '../../components/forms/controls.js';
import ActionGroup from '../../components/ui/action-group.js';
import Badge from '../../components/ui/badge.js';
import BottomBar from '../../components/ui/bottom-bar.js';
import Button from '../../components/ui/button/index.js';
import Card from '../../components/ui/card.js';
import Icon from '../../components/ui/icon.js';
import LoadingView from '../../components/loading-view.js';
import LiffHeader from '../../components/ui/liff-header.js';
import PrivacyNote from '../../components/ui/privacy-note.js';
import StatusView from '../../components/ui/status-view.js';
import styles from './shopping.module.css';
import { cartCount, cartTotal, yen, type CartLine, type Delivery, type OrderQuote, type OrderState, type PastOrder, type PlacedOrder, type ShopProduct, type ShopVariant } from './types.js';

function Frame({ title, storeName, onBack, action, children, bar }: { title: string; storeName: string; onBack?: () => void; action?: { label: string; onClick: () => void }; children: ReactNode; bar?: ReactNode }) {
  return (
    <div className={styles.page}>
      <LiffHeader title={title} storeName={storeName} onBack={onBack} action={action} />
      <main className={`mx-auto w-full max-w-md space-y-4 px-4 pt-4 ${styles.content}`}>{children}</main>
      {bar && <BottomBar>{bar}</BottomBar>}
    </div>
  );
}

function Price({ variant, from = false, large = false }: { variant: ShopVariant; from?: boolean; large?: boolean }) {
  return (
    <>
      <strong className={`liff-num text-ink ${large ? 'text-[22px]' : 'text-[15px]'}`}>{yen(variant.price)}{from ? '〜' : ''}</strong>
      {variant.compareAt && <span className="liff-num text-xs text-liff-sub line-through">{yen(variant.compareAt)}</span>}
    </>
  );
}
function NoPhoto() {
  return <span className={styles.noPhoto}><Icon name="image" className="h-8 w-8" /><span className="sr-only">写真はありません</span></span>;
}
const variantName = (line: CartLine) => (line.product.variants.length > 1 && line.variant.label !== line.product.name ? line.variant.label : '');
const cheapest = (product: ShopProduct) => product.variants.reduce((low, item) => (Number(item.available) - Number(low.available) || low.price - item.price) > 0 ? item : low);
const soldOut = (product: ShopProduct) => product.variants.every((item) => !item.available);

const STATE: Record<OrderState, { label: string; tone: 'confirmed' | 'pending' | 'info' | 'neutral' }> = {
  awaiting_payment: { label: 'お支払い待ち', tone: 'pending' },
  preparing: { label: '発送の準備中', tone: 'info' },
  partly_shipped: { label: '一部を発送済み', tone: 'info' },
  shipped: { label: '発送済み', tone: 'confirmed' },
  cancelled: { label: 'キャンセル', tone: 'neutral' },
  refunded: { label: '返金済み', tone: 'neutral' },
};

/** 注文履歴。状態に合わせて、次に見たい物を1つだけボタンにする。 */
export function OrderHistory({ storeName, orders, failed = false, onBack, onOpen, onReload }: {
  storeName: string; /** null は読み込み中。 */ orders: PastOrder[] | null; failed?: boolean; onBack: () => void; onOpen: (url: string) => void; onReload: () => void;
}) {
  return (
    <Frame title="注文履歴" storeName={storeName} onBack={onBack}>
        {failed ? <StatusView icon="wifi-off" title="注文を読み込めませんでした" body="通信状況を確認して、もう一度お試しください。" action={{ label: 'もう一度読み込む', onClick: onReload }} />
          : !orders ? <LoadingView label="注文を読み込んでいます" />
            : orders.length === 0 ? <StatusView icon="list" title="注文はまだありません" body="LINEでのご注文が、ここに並びます。" action={{ label: '商品を見る', onClick: onBack }} />
              : <div className="space-y-3">{orders.map((order) => {
                const state = STATE[order.state];
                const tracking = order.state === 'shipped' || order.state === 'partly_shipped' ? order.trackingUrl : null;
                const [first] = order.items;
                const more = order.items.length - 1;
                return (
                  <Card key={order.id}>
                    <div className={styles.order}>
                      <div className="flex items-center justify-between gap-2"><Badge tone={state.tone} size="md">{state.label}</Badge><span className="liff-num text-xs text-liff-sub">{order.date}・{order.number}</span></div>
                      <div className={styles.orderItem}>
                        <span className={styles.orderThumb}>{first?.image ? <img src={first.image} alt="" /> : <NoPhoto />}</span>
                        <span className="min-w-0">
                          <span className="line-clamp-2 text-[13px] leading-5 font-semibold text-ink">{first?.name}{first && first.quantity > 1 ? ` × ${first.quantity}` : ''}</span>
                          <span className="block text-xs text-liff-sub">{more > 0 ? `ほか${more}種類・` : ''}<span className="liff-num">{yen(order.total)}</span></span>
                        </span>
                      </div>
                      <Button variant="compact-secondary" onClick={() => onOpen(tracking ?? order.statusUrl)}>{tracking ? '配送状況を見る' : '注文のページを見る'}</Button>
                    </div>
                  </Card>
                );
              })}</div>}
    </Frame>
  );
}

/** 商品の一覧。売り切れも並べ、詳細で確かめられるようにする。 */
export function ProductList({ storeName, collections, selected, products, cart, onCollection, onOpen, onCart, onOrders }: {
  storeName: string; onOrders: () => void; collections: Array<{ id: string; name: string }>; /** 空は「すべて」。 */ selected: string; products: ShopProduct[]; cart: CartLine[];
  onCollection: (id: string) => void; onOpen: (product: ShopProduct) => void; onCart: () => void;
}) {
  const count = cartCount(cart);
  return (
    <Frame title="ショッピング" storeName={storeName} action={{ label: '注文履歴', onClick: onOrders }} bar={count > 0 && (
      <Button onClick={onCart}>カートを見る（{count}点・{yen(cartTotal(cart))}）</Button>
    )}>
      {collections.length > 0 && (
        <div className={styles.chips} role="radiogroup" aria-label="商品の種類">
          {[{ id: '', name: 'すべて' }, ...collections].map(({ id, name }) => <Button key={id} variant="chip" role="radio" aria-checked={id === selected} onClick={() => onCollection(id)}>{name}</Button>)}
        </div>
      )}
      {products.length === 0 ? <StatusView icon="info" title="商品は準備中です" /> : (
        <div className={styles.grid}>
          {products.map((product) => {
            const low = cheapest(product);
            const out = soldOut(product);
            return (
              <Card key={product.id}>
                <Button variant="plain" onClick={() => onOpen(product)}>
                  <span className={styles.tile}>
                    <span className={`${styles.photo} ${out ? styles.soldOut : ''}`}>
                      {product.images[0] ? <img src={product.images[0]} alt="" loading="lazy" /> : <NoPhoto />}
                      {out ? <span className={styles.flag}><Badge tone="neutral">売り切れ</Badge></span> : product.variants.length === 1 && low.left !== null && low.left <= 3 ? <span className={styles.flag}><Badge tone="urgent">{`残り${low.left}点`}</Badge></span> : null}
                    </span>
                    <span className={styles.tileText}>
                      <span className="line-clamp-2 text-[13px] leading-5 font-semibold text-ink">{product.name}</span>
                      <span className={styles.tilePrice}><Price variant={low} from={product.variants.some((item) => item.price !== low.price)} /></span>
                    </span>
                  </span>
                </Button>
              </Card>
            );
          })}
        </div>
      )}
    </Frame>
  );
}

function Counter({ value, max, onChange, label }: { value: number; max: number | null; onChange: (value: number) => void; label: string }) {
  return (
    <div className={styles.counter} role="group" aria-label={label}>
      <Button variant="counter" aria-label="1つ減らす" disabled={value <= 1} onClick={() => onChange(value - 1)}><Icon name="minus" className="h-4 w-4" /></Button>
      <span className="liff-num min-w-6 text-center text-[15px] font-bold text-ink" aria-live="polite">{value}</span>
      <Button variant="counter" aria-label="1つ増やす" disabled={max !== null && value >= max} onClick={() => onChange(value + 1)}><Icon name="plus" className="h-4 w-4" /></Button>
    </div>
  );
}

/** 商品の詳細。種類と数を選び、カートへ入れる。 */
export function ProductDetail({ storeName, product, variant, quantity, taxesIncluded = true, busy = false, error, onVariant, onQuantity, onAdd, onBack }: {
  storeName: string; product: ShopProduct; variant: ShopVariant; quantity: number; taxesIncluded?: boolean; busy?: boolean; error?: string;
  onVariant: (variant: ShopVariant) => void; onQuantity: (value: number) => void; onAdd: () => void; onBack: () => void;
}) {
  const photos = useRef<HTMLDivElement>(null);
  const [photo, setPhoto] = useState(0);
  return (
    <Frame title="商品" storeName={storeName} onBack={onBack} bar={variant.available
      ? <Button busy={busy} onClick={onAdd}>カートに入れる（{yen(variant.price * quantity)}）</Button>
      : <Button disabled>売り切れです</Button>}>
      {error && <FieldError>{error}</FieldError>}
      <div ref={photos} className={styles.heroPhotos} onScroll={(event) => setPhoto(Math.round(event.currentTarget.scrollLeft / event.currentTarget.clientWidth))}>
        {product.images.length ? product.images.map((src, index) => <div key={src + index} className={styles.heroPhoto}><img src={src} alt={index === 0 ? product.name : ''} /></div>) : <div className={styles.heroPhoto}><NoPhoto /></div>}
      </div>
      {product.images.length > 1 && <div className={styles.dots} aria-hidden="true">{product.images.map((src, index) => <span key={src + index} className={`${styles.dot} ${index === photo ? styles.dotOn : ''}`} />)}</div>}
      <div>
        <h1 className="text-lg leading-7 font-bold text-ink">{product.name}</h1>
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2"><Price variant={variant} large /><span className="text-xs text-liff-sub">{taxesIncluded ? '税込' : '税別'}</span></p>
      </div>
      {product.variants.length > 1 && (
        <section aria-label="種類">
          <p className="mb-2 text-[13px] font-bold text-ink">種類</p>
          <div className={styles.options} role="radiogroup" aria-label="種類">
            {product.variants.map((item) => <Button key={item.id} variant="choice" role="radio" aria-checked={item.id === variant.id} unavailable={!item.available} onClick={() => onVariant(item)}>{item.label}</Button>)}
          </div>
        </section>
      )}
      {variant.available && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] font-bold text-ink">数{variant.left !== null && variant.left <= 3 && <span className="ml-2 font-normal text-danger">残り{variant.left}点</span>}</span>
          <Counter value={quantity} max={variant.left} onChange={onQuantity} label="数" />
        </div>
      )}
      <p className="text-[13px] leading-6 whitespace-pre-line text-liff-sub">{product.description}</p>
    </Frame>
  );
}

function Sums({ rows, total }: { rows: Array<[string, string]>; total?: number }) {
  return (
    <div className={`${styles.sums} text-[13px] text-liff-sub`}>
      {rows.map(([name, value]) => <p key={name} className={styles.sum}><span>{name}</span><span className="liff-num text-ink">{value}</span></p>)}
      {total !== undefined && <p className={`${styles.sum} ${styles.sumTotal}`}><span className="font-bold text-ink">合計（税込）</span><strong className="liff-num text-lg text-ink">{yen(total)}</strong></p>}
    </div>
  );
}

/** カート。支払いの直前に在庫を確かめ直し、足りない物はここで知らせる。 */
export function Cart({ storeName, lines, notice, savedDelivery = false, busy = false, onQuantity, onRemove, onNext, onBack }: {
  storeName: string; lines: CartLine[]; notice?: string; busy?: boolean; /** 保存したお届け先があり、入力の段を飛ばせる。 */ savedDelivery?: boolean; onQuantity: (index: number, value: number) => void; onRemove: (index: number) => void; onNext: () => void; onBack: () => void;
}) {
  if (lines.length === 0) {
    return <Frame title="カート" storeName={storeName} onBack={onBack}><StatusView icon="info" title="カートは空です" body="商品を選んで、カートに入れてください。" action={{ label: '商品を見る', onClick: onBack }} /></Frame>;
  }
  return (
    <Frame title="カート" storeName={storeName} onBack={onBack} bar={<Button busy={busy} onClick={onNext}>{savedDelivery ? 'ご注文の確認へ進む' : 'お届け先へ進む'}</Button>}>
      {notice && <FieldError>{notice}</FieldError>}
      <Card>
        <div className={styles.lines}>
          {lines.map((line, index) => (
            <div key={line.variant.id} className={styles.line}>
              <div className={styles.thumb}>{line.product.images[0] ? <img src={line.product.images[0]} alt="" /> : <NoPhoto />}</div>
              <div className="min-w-0">
                <p className="text-[13px] leading-5 font-semibold text-ink">{line.product.name}</p>
                {variantName(line) && <p className="text-xs text-liff-sub">{variantName(line)}</p>}
                <p className="liff-num mt-0.5 text-sm font-bold text-ink">{yen(line.variant.price)}</p>
                <div className="mt-2 flex items-center justify-between">
                  <Counter value={line.quantity} max={line.variant.left} onChange={(value) => onQuantity(index, value)} label={`${line.product.name}の数`} />
                  <Button variant="text" onClick={() => onRemove(index)}>外す</Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </Card>
      <Card><Sums rows={[['小計', yen(cartTotal(lines))], ['送料', savedDelivery ? '次の画面で分かります' : 'お届け先を入れると分かります']]} /></Card>
    </Frame>
  );
}

/** お名前と住所。入れた内容は Shopify の支払い画面へ渡し、もう一度入れずに済むようにする。 */
export function DeliveryForm({ storeName, value, errors = {}, error, busy = false, remember, saved = false, onRemember, onChange, onNext, onBack }: {
  storeName: string; value: Delivery; errors?: Partial<Record<keyof Delivery, string>>; error?: string; busy?: boolean; /** 次回のために保存することへの同意。 */ remember: boolean; /** すでに保存したお届け先を直している。 */ saved?: boolean; onRemember: (value: boolean) => void; onChange: (value: Delivery) => void; onNext: () => void; onBack: () => void;
}) {
  const text = (key: keyof Delivery, label: string, props: { type?: string; autoComplete?: string; inputMode?: 'tel' | 'email' } = {}) => (
    <div>
      <LiffFieldLabel htmlFor={`shop-${key}`} label={label} required />
      <TextInput id={`shop-${key}`} value={value[key]} aria-invalid={Boolean(errors[key])} onChange={(event) => onChange({ ...value, [key]: event.target.value })} {...props} />
      {errors[key] && <FieldError>{errors[key]}</FieldError>}
    </div>
  );
  return (
    <Frame title="お届け先" storeName={storeName} onBack={onBack} bar={<Button busy={busy} onClick={onNext}>内容を確かめる</Button>}>
      {error && <FieldError>{error}</FieldError>}
      <Card>
        <div className={styles.fields}>
          <div className={styles.two}>{text('lastName', '姓', { autoComplete: 'family-name' })}{text('firstName', '名', { autoComplete: 'given-name' })}</div>
          <AddressFields name="address" errors={errors} draft={value} onChange={(_, next) => onChange({ ...value, ...(next as Partial<Delivery>) })} />
          {text('phone', '電話番号', { type: 'tel', inputMode: 'tel', autoComplete: 'tel' })}
          {text('email', 'メールアドレス', { type: 'email', inputMode: 'email', autoComplete: 'email' })}
        </div>
      </Card>
      <Card>
        <label className={styles.remember}>
          <ChoiceInput type="checkbox" checked={remember} onChange={(event) => onRemember(event.target.checked)} />
          <span className="text-sm font-semibold text-ink">次回から入力を省く</span>
          <span className={`${styles.rememberNote} text-xs leading-5 text-liff-sub`}>{saved && !remember ? '進むと、保存したお届け先を消します。' : 'お名前・お届け先・電話番号・メールアドレスを、このお店でのお買い物のために保存します。'}</span>
        </label>
      </Card>
      <PrivacyNote />
    </Frame>
  );
}

function OrderLines({ lines }: { lines: PlacedOrder['lines'] }) {
  return (
    <div className="px-3.5 py-2">
      {lines.map((line, index) => (
        <p key={line.name + index} className="flex justify-between gap-3 py-1 text-[13px] leading-5 text-ink">
          <span className="min-w-0">{line.name} × {line.quantity}</span>
          <span className="liff-num shrink-0">{yen(line.amount)}</span>
        </p>
      ))}
    </div>
  );
}

/** 支払いの前の確認。ここから同じ LINE の画面のまま、Shopify の支払い画面へ移る。 */
export function Confirm({ storeName, order, delivery, saved = false, busy = false, blocked = false, error, legalUrl, onContact, onPay, onEdit, onBack }: {
  storeName: string; order: Omit<OrderQuote, 'legalUrl'>; delivery: Delivery; saved?: boolean; busy?: boolean; /** このお届け先へは送れない。 */ blocked?: boolean; error?: string; /** Shopify に登録した特定商取引法の表示。 */ legalUrl: string | null; onContact: () => void; onPay: () => void; onEdit: () => void; onBack: () => void;
}) {
  return (
    <Frame title="ご注文の確認" storeName={storeName} onBack={onBack} bar={blocked ? <Button onClick={onEdit}>お届け先を変える</Button> : <Button busy={busy} onClick={onPay}>お支払いへ進む（{yen(order.total)}）</Button>}>
      {error && <FieldError>{error}</FieldError>}
      <Card><OrderLines lines={order.lines.map((line) => ({ name: `${line.product.name}${variantName(line) ? `（${variantName(line)}）` : ''}`, quantity: line.quantity, amount: line.variant.price * line.quantity }))} /><Sums rows={[['小計', yen(order.subtotal)], [blocked ? '送料' : `送料（${order.shippingName}）`, blocked ? '—' : yen(order.shipping)]]} total={blocked ? undefined : order.total} /></Card>
      <Card>
        <div className="flex items-start justify-between gap-3 p-3.5">
          <div className="min-w-0 text-[13px] leading-6 text-ink">
            <p className="flex items-center gap-2 font-bold">お届け先{saved && <Badge tone="neutral">保存した内容</Badge>}</p>
            <p>{delivery.lastName} {delivery.firstName} 様</p>
            <p>〒{delivery.postalCode} {delivery.prefecture}{delivery.city}{delivery.addressLine1} {delivery.addressLine2}</p>
            <p className="text-liff-sub">{delivery.phone}・{delivery.email}</p>
          </div>
          <Button variant="inline-action" onClick={onEdit}>変える</Button>
        </div>
      </Card>
      {!blocked && <p className="text-xs leading-5 text-liff-sub">次の画面で、お支払い方法を選びます。カードの番号は、お店にも musubo にも残りません。</p>}
      <div className="flex flex-wrap justify-center gap-x-5 gap-y-2">{legalUrl && <Button variant="link" href={legalUrl}>特定商取引法に基づく表示</Button>}<Button variant="link" onClick={onContact}>お店に問い合わせる</Button></div>
    </Frame>
  );
}

/** 注文を受け付けた後。Shopify からの知らせを受けて出す。 */
export function Done({ storeName, order, onShop, onClose }: { storeName: string; order: PlacedOrder; onShop: () => void; onClose: () => void }) {
  const { waiting } = order;
  return (
    <Frame title="ご注文の完了" storeName={storeName} bar={<ActionGroup equalWidth><Button variant="secondary" onClick={onShop}>買い物を続ける</Button><Button onClick={onClose}>トークへ戻る</Button></ActionGroup>}>
      <StatusView large icon={waiting ? 'clock' : 'check'} tone={waiting ? 'wait' : 'success'} title={waiting ? 'ご注文を受け付けました' : 'ご注文ありがとうございます'} body={`注文番号 ${order.number}\n${waiting ? 'お支払いがまだです。\nお支払いの方法は、お店からのメールをご確認ください。' : 'ご注文の内容は、トークでもお知らせします。'}`} />
      <Card><OrderLines lines={order.lines} /><Sums rows={[['小計', yen(order.subtotal)], [order.shippingName ? `送料（${order.shippingName}）` : '送料', yen(order.shipping)]]} total={order.total} /></Card>
    </Frame>
  );
}

/** 開いてから商品がそろうまで。 */
export function Loading({ storeName }: { storeName: string }) {
  return <Frame title="ショッピング" storeName={storeName}><LoadingView label="商品を読み込んでいます" /></Frame>;
}

/** 支払いの結果を待つ・やめた・読めない時。 */
export function Notice({ storeName, kind, busy = false, error, onAction, onCart, onOrders }: { storeName: string; busy?: boolean; error?: string; kind: 'checking' | 'slow' | 'left' | 'failed' | 'closed'; /** 公開を止めている間も、これまでの注文は見られるようにする。 */ onOrders?: () => void; /** 支払わずに戻った時だけ渡す。 */ onCart?: () => void; onAction: () => void }) {
  const view = {
    checking: { icon: 'clock', tone: 'wait', title: 'お支払いを確かめています', body: 'このまま少しお待ちください。', action: undefined },
    slow: { icon: 'clock', tone: 'wait', title: 'お支払いの確認に時間がかかっています', body: 'もう一度お支払いをしないでください。\n確認できたら、トークでお知らせします。', action: 'トークへ戻る' },
    left: { icon: 'info', tone: 'muted', title: 'お支払いは終わっていません', body: 'カートの中身とお届け先は残っています。', action: 'お支払いへ戻る' },
    failed: { icon: 'wifi-off', tone: 'neutral', title: '商品を読み込めませんでした', body: '通信状況を確認して、もう一度お試しください。', action: 'もう一度読み込む' },
    closed: { icon: 'info', tone: 'muted', title: 'ただいま準備中です', body: 'お店の準備ができるまで、少しお待ちください。', action: undefined },
  }[kind] as { icon: 'clock' | 'info' | 'wifi-off'; tone: 'wait' | 'muted' | 'neutral'; title: string; body: string; action?: string };
  return <Frame title="ショッピング" storeName={storeName} onBack={onCart} action={onOrders && { label: '注文履歴', onClick: onOrders }}>{error && <FieldError>{error}</FieldError>}<StatusView icon={view.icon} tone={view.tone} title={view.title} body={view.body} action={view.action ? { label: view.action, onClick: onAction, busy } : undefined} />{onCart && <div className="flex justify-center"><Button variant="text-action" onClick={onCart}>カートを見る</Button></div>}</Frame>;
}
