import { useState, type ReactNode } from 'react';
import { formatPhone, formatPostalInput } from '@line-crm/shared';
import { AddressFields } from '../../components/form-address-fields.js';
import { autoHyphen } from '../../components/forms/auto-hyphen.js';
import { CheckboxField } from '../../components/forms/checkbox-field.js';
import { FieldError, LiffFieldLabel, TextInput } from '../../components/forms/controls.js';
import { TextField } from '../../components/forms/text-field.js';
import Badge from '../../components/ui/badge.js';
import ConfirmDialog from '../../components/ui/confirm-dialog.js';
import BottomBar from '../../components/ui/bottom-bar.js';
import Button from '../../components/ui/button/index.js';
import Card from '../../components/ui/card.js';
import Icon from '../../components/ui/icon.js';
import LiffHeader from '../../components/ui/liff-header.js';
import OptionGroup from '../../components/ui/option-group.js';
import PrivacyNote from '../../components/ui/privacy-note.js';
import ProductPhoto, { ProductPhotos } from '../../components/ui/product-photo.js';
import StatusView from '../../components/ui/status-view.js';
import styles from './delivery-order.module.css';

/** 料理に足せる物（大盛りなど）。 */
export interface Extra { id: string; name: string; price: number; soldOut?: boolean }
export interface Dish { extras?: Extra[]; id: string; name: string; description: string; price: number; photo?: string; soldOut?: boolean }
export interface Line { dish: Dish; quantity: number; extras?: Extra[] }
/** 配達の見積もり。支払いの直前に取り直す。 */
export interface Quote { minutes: string; fee: number; /** 配達料を商品の値段に含めるお店。「○円以上は0円」のお店とは書き方を分ける。 */ included?: boolean }
export type Stage = 'waiting' | 'cooking' | 'coming' | 'delivered';
const yen = (value: number) => `${value.toLocaleString('ja-JP')}円`;
const feeText = (fee: number, included?: boolean) => included ? '0円（商品の代金に含みます）' : yen(fee);
const unit = ({ dish, extras = [] }: Pick<Line, 'dish' | 'extras'>) => dish.price + extras.reduce((sum, extra) => sum + extra.price, 0);
const total = (lines: Line[]) => lines.reduce((sum, line) => sum + unit(line) * line.quantity, 0);
const Extras = ({ extras = [] }: { extras?: Extra[] }) => extras.map((extra) => <span key={extra.id} className="block text-xs leading-5 font-normal text-liff-sub">＋ {extra.name}</span>);
const noop = () => undefined;

function Frame({ title, store, onBack, history, children, bar }: { title: string; store: string; onBack?: () => void; history?: boolean; children: ReactNode; bar?: ReactNode }) {
  return <div className={styles.page}>
    <LiffHeader title={title} storeName={store} onBack={onBack} action={history ? { label: '注文履歴', onClick: noop } : undefined} />
    <main className={`mx-auto w-full max-w-md space-y-4 px-4 pt-4 ${styles.content}`}>{children}</main>
    {bar && <BottomBar>{bar}</BottomBar>}
  </div>;
}

/** お届け先と、着く目安・配達料。注文の前に、届くかどうかを先に知らせる。 */
function Destination({ address, quote }: { address?: string; quote?: Quote }) {
  return <Card><div className={styles.address}>
    <Icon name="map-pin" className="h-5 w-5 text-liff-sub" />
    {address ? <span className="min-w-0 text-[13px] leading-5 text-ink"><span className="block truncate font-bold">{address}</span><span className="block text-xs text-liff-sub">{quote && `約${quote.minutes}分・配達料 ${feeText(quote.fee, quote.included)}`}</span></span>
      : <span className="text-[13px] font-bold text-ink">お届け先を入れてください</span>}
    <Button variant="inline-action" onClick={noop}>{address ? '変更する' : '入れる'}</Button>
  </div></Card>;
}

export function MenuList({ store, address, quote, categories, dishes, cart = [] }: { store: string; address?: string; quote?: Quote; categories: string[]; dishes: Dish[]; cart?: Line[] }) {
  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  return <Frame title="デリバリー" store={store} history bar={count > 0 && <Button>カートを見る（{count}点・{yen(total(cart))}）</Button>}>
    <Destination address={address} quote={quote} />
    <OptionGroup label="メニューの種類" look="chip" value={categories[0]!} options={categories.map((label) => ({ id: label, label }))} onChange={noop} />
    <Card><div className={styles.items}>{dishes.map((dish) => <Button key={dish.id} variant="plain" onClick={noop}><span className={styles.item}>
      <span className="min-w-0"><span className="block text-[15px] leading-6 font-bold text-ink">{dish.name}</span><span className="line-clamp-2 text-xs leading-5 text-liff-sub">{dish.description}</span>
        <span className="mt-1 flex items-center gap-2"><strong className="liff-num text-[15px] text-ink">{yen(dish.price)}</strong>{dish.soldOut && <Badge tone="neutral">売り切れ</Badge>}</span></span>
      <ProductPhoto look="cart" src={dish.photo} dimmed={dish.soldOut} />
    </span></Button>)}</div></Card>
  </Frame>;
}

/** 数。減らす・数・増やすを1つの枠にまとめる。カートでは、1の時に減らすと外れる。 */
function Counter({ value, label, removable = false }: { value: number; label: string; removable?: boolean }) {
  const last = value <= 1;
  return <div className={styles.counter} role="group" aria-label={label} data-size={removable ? 'small' : undefined}>
    <Button variant="plain" aria-label={removable && last ? 'カートから外す' : '1つ減らす'} disabled={last && !removable} onClick={noop}><Icon name={removable && last ? 'trash' : 'minus'} className="h-5 w-5" /></Button>
    <span className="liff-num text-ink">{value}</span>
    <Button variant="plain" aria-label="1つ増やす" onClick={noop}><Icon name="plus" className="h-5 w-5" /></Button>
  </div>;
}

export function DishDetail({ store, dish, quantity, chosen = [] }: { store: string; dish: Dish; quantity: number; /** 選んだ追加の id。 */ chosen?: string[] }) {
  const extras = (dish.extras ?? []).filter((extra) => chosen.includes(extra.id));
  return <Frame title="メニュー" store={store} onBack={noop} bar={<div className={styles.addBar}><Counter value={quantity} label="数" /><Button>カートに入れる　{yen(unit({ dish, extras }) * quantity)}</Button></div>}>
    <ProductPhotos images={dish.photo ? [dish.photo] : []} name={dish.name} />
    <div><h2 className="text-lg leading-7 font-bold text-ink">{dish.name}</h2><p className="mt-1 flex items-baseline gap-2"><strong className="liff-num text-[22px] text-ink">{yen(dish.price)}</strong><span className="text-xs text-liff-sub">税込</span></p></div>
    <p className="text-[13px] leading-6 text-liff-sub">{dish.description}</p>
    {dish.extras?.length ? <div className="space-y-2"><p className="text-[13px] font-bold text-ink">追加する</p><Card><div className={styles.items}>{dish.extras.map((extra) => <div key={extra.id} className="flex items-center justify-between px-3.5 py-1"><CheckboxField label={extra.name} checked={chosen.includes(extra.id)} disabled={extra.soldOut} onChange={noop} /><span className="liff-num text-[13px] text-ink">{extra.soldOut ? '売り切れ' : `+${yen(extra.price)}`}</span></div>)}</div></Card></div> : null}
  </Frame>;
}

function Sums({ lines, fee, included, minimumNote }: { lines: Line[]; fee: number; included?: boolean; minimumNote?: string }) {
  return <div className={`${styles.sums} text-[13px] text-liff-sub`}>
    <p className={styles.sum}><span>商品</span><span className="liff-num text-ink">{yen(total(lines))}</span></p>
    <p className={styles.sum}><span>配達料</span><span className="liff-num text-ink">{feeText(fee, included)}</span></p>
    {minimumNote && <p>{minimumNote}</p>}
    <p className={`${styles.sum} ${styles.total}`}><span className="font-bold text-ink">合計（税込）</span><strong className="liff-num text-lg text-ink">{yen(total(lines) + fee)}</strong></p>
  </div>;
}

export function Cart({ store, lines, quote, freeFrom }: { store: string; lines: Line[]; quote: Quote; freeFrom?: number }) {
  const gone = lines.some(({ dish }) => dish.soldOut);
  const left = freeFrom ? freeFrom - total(lines) : 0;
  return <Frame title="カート" store={store} onBack={noop} bar={<Button disabled={gone}>{gone ? '売り切れの料理を外してください' : 'ご注文の確認へ進む'}</Button>}>
    <Card><div className={styles.items}>{lines.map(({ dish, quantity, extras }) => <div key={dish.id} className={styles.line}><ProductPhoto look="cart" src={dish.photo} /><div>
      <p className="text-[13px] leading-5 font-semibold text-ink">{dish.name}<Extras extras={extras} /></p><p className="liff-num flex items-center gap-2 text-sm font-bold text-ink">{yen(unit({ dish, extras }))}{dish.soldOut && <Badge tone="neutral">売り切れ</Badge>}</p>
      <div className="mt-2 flex justify-end">{dish.soldOut ? <Button variant="inline-action" onClick={noop}>外す</Button> : <Counter value={quantity} label={`${dish.name}の数`} removable />}</div>
    </div></div>)}</div></Card>
    <Card><Sums lines={lines} fee={quote.fee} included={quote.included} minimumNote={left > 0 && !lines.some(({ dish }) => dish.soldOut) ? `あと${yen(left)}で配達料が0円になります` : undefined} /></Card>
  </Frame>;
}

const FILLED = { postalCode: '158-0094', prefecture: '東京都', city: '世田谷区', addressLine1: '玉川1-2-3', addressLine2: '見本マンション 201' };
const EMPTY = { postalCode: '', prefecture: '', city: '', addressLine1: '', addressLine2: '' };
const MISSING = { postalCode: '郵便番号を入れてください', prefecture: '都道府県を選んでください', city: '市区町村を入れてください', addressLine1: '番地を入れてください' };
/**
 * お届け先。お名前・住所・電話番号は必ず入れてもらう。
 * 友だち情報にある内容は、はじめから入っている（known）。登録するかは、届くと分かった後に1回だけ聞く（ask）。
 */
export function DestinationForm({ store, known = 'none', filled = known === 'all', missing = false, outside = false, ask = false, changed = false }: { store: string; /** 友だち情報に登録がある所。 */ known?: 'none' | 'contact' | 'all'; filled?: boolean; missing?: boolean; outside?: boolean; ask?: boolean; /** 登録した内容を直した。 */ changed?: boolean }) {
  const contact = filled || known !== 'none';
  const [phone, setPhone] = useState(contact ? formatPhone('09000000000') : '');
  const [address, setAddress] = useState(filled ? changed ? { ...FILLED, addressLine1: '玉川4-5-6', addressLine2: '見本ビル 3階' } : FILLED : EMPTY);
  return <Frame title="お届け先" store={store} onBack={noop} bar={<Button>{outside ? 'もう一度確かめる' : '届くか確かめる'}</Button>}>
    {outside && <FieldError>このお届け先は、配達できる範囲の外です。住所を確かめてください。</FieldError>}
    {known !== 'none' && !changed && <p className="text-xs leading-5 text-liff-sub">登録されている内容を入れました。</p>}
    <Card><div className={styles.fields}>
      <TextField id="d-name" label="お名前" autoComplete="name" value={contact ? '見本 花子' : ''} error={missing ? 'お名前を入れてください' : undefined} onChange={noop} />
      <TextField id="d-phone" label="電話番号" type="tel" inputMode="tel" autoComplete="tel" value={phone} error={missing ? '電話番号を入れてください' : undefined} {...autoHyphen(formatPhone, setPhone)} />
      <AddressFields name="address" errors={missing ? MISSING : {}} draft={address} onChange={(_, next) => { const value = next as typeof EMPTY; setAddress({ ...value, postalCode: formatPostalInput(value.postalCode) }); }} />
      <div><LiffFieldLabel htmlFor="d-note" label="配達への伝言" /><TextInput id="d-note" value={filled ? 'オートロックは201を呼んでください' : ''} onChange={noop} /></div>
    </div></Card>
    {changed && <Card><CheckboxField label="登録した内容も変える" note="選ばない時は、今回のお届けだけに使います。" checked={false} onChange={noop} /></Card>}
    <p className="text-xs leading-5 text-liff-sub">お名前・お届け先・電話番号・伝言は、配達のために Uber Direct へ渡します。お届けについてのお問い合わせに答える時も、共有することがあります。</p>
    <PrivacyNote />
    <ConfirmDialog open={ask} surface="sheet" title="登録すると、次回から料理を選ぶだけです" onCancel={noop} footer={<div className={styles.askActions}><Button onClick={noop}>登録する</Button><Button variant="secondary" onClick={noop}>今回だけ使う</Button></div>}>
      <ul className={styles.askPoints}>{['お名前・電話番号・お届け先が、自動で入ります', '登録した内容は、いつでも変えられます'].map((text) => <li key={text}><Icon name="check" className="h-4 w-4" />{text}</li>)}</ul>
      <p className="mt-3 text-xs leading-5 text-liff-sub">お店の友だち情報に登録します。お店のスタッフも、ご注文やご連絡のために見ます。</p>
    </ConfirmDialog>
  </Frame>;
}

export function Confirm({ store, lines, quote, error, saved = false }: { store: string; lines: Line[]; quote: Quote; error?: string; /** 友だち情報から入れたお届け先。 */ saved?: boolean }) {
  return <Frame title="ご注文の確認" store={store} onBack={noop} bar={<Button>お支払いへ進む（{yen(total(lines) + quote.fee)}）</Button>}>
    {error && <FieldError>{error}</FieldError>}
    <Card><div className="px-3.5 pt-3">{lines.map(({ dish, quantity, extras }) => <p key={dish.id} className="flex justify-between gap-3 py-1 text-[13px] text-ink"><span>{dish.name} × {quantity}<Extras extras={extras} /></span><span className="liff-num">{yen(unit({ dish, extras }) * quantity)}</span></p>)}</div><Sums lines={lines} fee={quote.fee} included={quote.included} /></Card>
    <Card><div className="flex items-start justify-between gap-3 p-3.5 text-[13px] leading-6 text-ink"><div><p className="flex items-center gap-2 font-bold">お届け先{saved && <Badge tone="neutral">登録した内容</Badge>}</p><p>見本 花子 様</p><p>〒158-0094 東京都世田谷区玉川1-2-3</p><p>見本マンション 201</p><p className="text-liff-sub">090-0000-0000</p></div><Button variant="inline-action">変更する</Button></div></Card>
    <Card><div className="flex items-center justify-between p-3.5 text-[13px] text-ink"><span className="font-bold">お届けの目安</span><span>約{quote.minutes}分</span></div></Card>
    <Card><div className="px-3.5 py-1"><CheckboxField label="箸・スプーンをつける" checked onChange={noop} /></div></Card>
    <p className="text-xs leading-5 text-liff-sub">お届けは、Uber Direct の配達パートナーが行います。</p>
    <p className="text-xs leading-5 text-liff-sub">お店が受け付けるとお料理を作り始めます。その後の取り消しは、お店にご連絡ください。カードの番号は、お店にも musubo にも残りません。</p>
    <div className="flex flex-wrap justify-center gap-x-5 gap-y-2"><Button variant="link">特定商取引法に基づく表示</Button><Button variant="link">お店に問い合わせる</Button></div>
  </Frame>;
}

const STAGES: Array<[Stage, string]> = [['waiting', 'お店の受付'], ['cooking', 'お料理の準備'], ['coming', '配達中'], ['delivered', 'お届け']];
const HEAD: Record<Stage, { title: string; body: string }> = {
  waiting: { title: 'お店の受付を待っています', body: '受け付けたら、トークでお知らせします。' },
  cooking: { title: 'お料理を準備しています', body: '19:10〜19:20 ごろにお届けします。' },
  coming: { title: 'お届けに向かっています', body: '19:15 ごろにお届けします。' },
  delivered: { title: 'お届けしました', body: 'ご注文ありがとうございました。' },
};
const TIMES = ['18:36', '18:58', '19:02', '19:14'];
export function OrderStatus({ store, stage, lines, fee }: { store: string; stage: Stage; lines: Line[]; fee: number }) {
  const at = STAGES.findIndex(([key]) => key === stage);
  const all = stage === 'delivered';
  return <Frame title="注文状況" store={store} history bar={stage === 'coming' ? <Button>配達の様子を見る</Button> : all ? <Button>もう一度注文する</Button> : stage === 'waiting' ? <Button variant="secondary">注文を取り消す</Button> : <Button variant="secondary">トークへ戻る</Button>}>
    <div className="px-1 text-center"><p className="text-xl font-bold text-ink">{HEAD[stage].title}</p><p className="mt-2 text-[13px] text-liff-sub">{HEAD[stage].body}</p></div>
    <Card><ol className={styles.steps}>{STAGES.map(([key, label], index) => { const done = all || index < at; return <li key={key} className={`${styles.step} ${done ? styles.done : index === at ? styles.now : ''}`}>
      <span className={styles.dot}>{done ? <Icon name="check" className="h-3.5 w-3.5" /> : index === at ? <Icon name="clock" className="h-3.5 w-3.5" /> : null}</span><span className={`pt-0.5 text-[13px] ${done || index === at ? 'font-bold text-ink' : 'text-liff-sub'}`}>{label}</span><span className="liff-num pt-0.5 text-xs text-liff-sub">{done ? TIMES[index] : ''}</span></li>; })}</ol></Card>
    <Card><p className="liff-num px-3.5 pt-3 text-xs text-liff-sub">注文番号 1229-04</p><div className="px-3.5 pt-1">{lines.map(({ dish, quantity, extras }) => <p key={dish.id} className="flex justify-between py-1 text-[13px] text-ink"><span>{dish.name} × {quantity}<Extras extras={extras} /></span><span className="liff-num">{yen(unit({ dish, extras }) * quantity)}</span></p>)}</div><Sums lines={lines} fee={fee} /></Card>
    <div className="flex justify-center"><Button variant="link">お店に問い合わせる</Button></div>
  </Frame>;
}

export function Refunded({ store, kind, amount }: { store: string; kind: 'declined' | 'courier' | 'canceled'; amount: number }) {
  return <Frame title="注文状況" store={store} history bar={<Button variant="secondary">トークへ戻る</Button>}>
    <StatusView icon="info" tone="muted" title={kind === 'declined' ? 'ご注文をお受けできませんでした' : kind === 'canceled' ? 'ご注文を取り消しました' : '配達を手配できませんでした'} body={`${kind === 'declined' ? 'お店の都合により、お受けできませんでした。\n' : kind === 'canceled' ? '' : 'ご注文を取り消しました。\n'}${kind === 'courier' ? `お支払いの${yen(amount)}は、全額お返しします。` : `${yen(amount)}は、お支払いになりません。`}`} />
    <p className="text-center text-xs leading-5 text-liff-sub">{kind === 'courier' ? 'カードの明細に反映される日は、カード会社によって違います。' : 'カードの明細に一度出ることがありますが、請求はされません。'}</p>
  </Frame>;
}
export function Closed({ store, paused = false }: { store: string; paused?: boolean }) { return <Frame title="デリバリー" store={store} history><StatusView icon="clock" tone="muted" title={paused ? 'ただいま受け付けていません' : 'ただいま受付時間外です'} body={paused ? '少し時間をおいて、もう一度開いてください。' : '次の受付は、あす 11:30 からです。'} /></Frame>; }

/** カードの欄は決済会社の部品が出す。番号はお店にも musubo にも通らない。 */
export function Payment({ store, amount, state = 'input' }: { store: string; amount: number; state?: 'input' | 'busy' | 'failed' }) {
  return <Frame title="お支払い" store={store} onBack={noop} bar={<Button disabled={state === 'busy'}>{state === 'busy' ? 'お支払いを確かめています…' : `${yen(amount)}を支払う`}</Button>}>
    {state === 'failed' && <FieldError>お支払いできませんでした。カードの番号を確かめるか、別のカードをお使いください。</FieldError>}
    <Card><div className="flex items-baseline justify-between p-3.5"><span className="text-[13px] font-bold text-ink">合計（税込）</span><strong className="liff-num text-lg text-ink">{yen(amount)}</strong></div></Card>
    <Card><div className={styles.fields}>
      <TextField id="p-number" label="カード番号" value={state === 'input' ? '' : '0000 0000 0000 0000'} placeholder="1234 1234 1234 1234" onChange={noop} />
      <TextField id="p-limit" label="有効期限" value={state === 'input' ? '' : '12 / 30'} placeholder="月 / 年" onChange={noop} />
      <TextField id="p-code" label="セキュリティコード" value={state === 'input' ? '' : '000'} placeholder="3けたか4けた" onChange={noop} />
    </div></Card>
    <p className="text-xs leading-5 text-liff-sub">お店が受け付けるまで、お支払いは確定しません。</p>
  </Frame>;
}
export function LoadFailed({ store }: { store: string }) { return <Frame title="デリバリー" store={store} bar={<Button>もう一度読み込む</Button>}><StatusView icon="info" tone="muted" title="メニューを表示できませんでした" body="電波の良い所で、もう一度お試しください。" /></Frame>; }

export function History({ store }: { store: string }) {
  const rows = [['配達中', 'info', '12/29 18:32・注文番号 1229-04', 'ジビエのミートソース × 2', 4100], ['お届け済み', 'confirmed', '12/20 19:05・注文番号 1220-05', 'ジビエのミートソース × 1', 2300], ['返金済み', 'neutral', '12/12 18:40・注文番号 1212-03', '季節のサラダ × 2', 3100]] as const;
  return <Frame title="注文履歴" store={store} onBack={noop}><div className="space-y-3">{rows.map(([label, tone, meta, name, sum]) => <Card key={meta}><div className="grid gap-3 p-3.5"><div className="flex items-center justify-between"><Badge tone={tone} size="md">{label}</Badge><span className="liff-num text-xs text-liff-sub">{meta}</span></div><p className="text-[13px] font-semibold text-ink">{name}<span className="block text-xs font-normal text-liff-sub">{yen(sum)}</span></p><Button variant="compact-secondary">{label === '配達中' ? '注文状況を見る' : '内容を見る'}</Button></div></Card>)}</div></Frame>;
}
