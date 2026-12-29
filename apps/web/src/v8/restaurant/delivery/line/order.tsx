import { MessageCircle, Phone, Printer } from 'lucide-react'
import Button from '@/components/shared/button'
import CopyTextButton from '@/components/shared/copy-text-button'
import Notice from '@/components/shared/notice'
import TextLink from '@/components/shared/text-link'
import { useNarrowViewport } from '@/lib/use-narrow-viewport'
import type { DeliveryOrderDetailData, DeliveryOrderItem } from '@/lib/restaurant-delivery-api'
import { COURIER_WORDS, DASH, formatClock, formatOrderNumber, formatYen } from '../format'
import styles from './line.module.css'

type Order = DeliveryOrderDetailData['order']
export const visitWord = (count: number) => count <= 1 ? 'はじめて' : `${count}回目`

/** 注文の題の下。だれの、何回目の注文かを先に伝える。 */
export function orderNote(order: Order): string {
  return [formatOrderNumber(order.orderNumber), ...(order.customer ? [`${visitWord(order.customer.orderCount)}のご注文`] : [])].join('・')
}

/** 調理場に貼る紙。お客さまの住所と電話は入れない。 */
export function printTicket(order: Order, items: DeliveryOrderItem[]) {
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0'
  document.body.append(frame)
  const doc = frame.contentDocument
  if (!doc) { frame.remove(); return }
  const add = (text: string, css: string) => { const line = doc.createElement('p'); line.textContent = text; line.style.cssText = `margin:0 0 6px;font-family:sans-serif;${css}`; doc.body.append(line) }
  add(formatOrderNumber(order.orderNumber), 'font-size:28px;font-weight:700')
  add(`お渡し ${formatClock(order.courier?.pickupAt ?? order.wantedAt)}`, 'font-size:20px;font-weight:700')
  for (const item of items) {
    add(`${item.quantity} × ${item.name}`, 'font-size:18px;font-weight:700;margin-top:12px')
    for (const option of item.options ?? []) add(`＋ ${option.name}${option.quantity > 1 ? ` ×${option.quantity}` : ''}`, 'font-size:16px;padding-left:24px')
    if (item.note) add(item.note, 'font-size:16px;padding-left:24px')
  }
  add(`箸・スプーン：${order.cutlery ? 'つける' : 'いらない'}`, 'font-size:16px;margin-top:16px')
  frame.contentWindow?.addEventListener('afterprint', () => frame.remove())
  frame.contentWindow?.print()
}

/** 配達のいまの様子。手配できない時だけ、店の人がすることを出す。 */
function Courier({ order }: { order: Order }) {
  const courier = order.courier
  if (!courier) return <p className={styles.text}>受け付けると、配達パートナーを手配します。</p>
  const { label, tone } = COURIER_WORDS[courier.stage]
  const text = courier.stage === 'to_store' && courier.pickupAt ? `${formatClock(courier.pickupAt)} ごろお店に着きます。`
    : courier.stage === 'to_customer' && courier.dropoffAt ? `${formatClock(courier.dropoffAt)} ごろお届けします。`
      : courier.stage === 'returned' ? 'お客さまに会えませんでした。お客さまに連絡して、返金するか決めてください。' : courier.stage === 'not_found' ? 'もう一度手配するか、注文をキャンセルして全額を返してください。' : ''
  return <>
    <Notice tone={tone === 'danger' ? 'danger' : tone === 'warning' ? 'warn' : tone === 'success' ? 'success' : 'info'} density="compact" heading={label}>{text}</Notice>
    {courier.name ? <p className={styles.courier}><span>配達パートナー<strong>{courier.name}さん{courier.vehicle ? `（${courier.vehicle}）` : ''}</strong></span>{courier.trackingUrl ? <Button size="compact" href={courier.trackingUrl} external>位置を見る</Button> : null}</p> : null}
  </>
}

/** LINE の注文の中身。左に料理とお金、右に配達とお届け先。スマホの幅では縦に並べる。 */
export default function LineOrder({ order, items }: { order: Order; items: DeliveryOrderItem[] }) {
  const money = order.money
  const phone = useNarrowViewport(767)
  const steps: Array<[string, string | null]> = [['ご注文', order.receivedAt], ['受け付け', order.acceptedAt], ['お店を出発', order.handedOverAt], ['お届け', order.courier?.deliveredAt ?? null]]
  const fees = money && order.courier?.cost != null ? order.courier.cost - money.customerFee + money.cardFee + money.musuboFee : null
  return <div className={styles.order}>
    <section className={styles.half} aria-label="料理">
      <div className={styles.halfHead}><strong>料理 {items.reduce((sum, item) => sum + item.quantity, 0)}点</strong><Button size="compact" onClick={() => printTicket(order, items)}><Printer size={16} aria-hidden="true" />印刷</Button></div>
      <ul className={styles.lines}>{items.map((item, index) => <li key={`${item.name}-${index}`}><b>×{item.quantity}</b><span><strong>{item.name}</strong>{item.options?.map((option) => <small key={option.name}>＋ {option.name}{option.quantity > 1 ? ` ×${option.quantity}` : ''}（{formatYen(option.amount)}）</small>)}{item.note ? <small>{item.note}</small> : null}</span><span>{formatYen(item.amount)}</span></li>)}</ul>
      <p className={styles.split}>箸・スプーン <strong>{order.cutlery ? 'つける' : 'いらない'}</strong></p>
      <dl className={styles.sums}>
        {money ? <><dt>商品</dt><dd>{formatYen(money.items)}</dd><dt>配達料</dt><dd>{formatYen(money.customerFee)}</dd></> : null}
        <dt data-total>お支払い（税込）</dt><dd data-total>{formatYen(order.totalAmount)}</dd>
        {money && money.refunded > 0 ? <><dt>返金</dt><dd data-refund>-{formatYen(money.refunded)}</dd></> : null}
        {money && fees !== null ? <><dt>手数料</dt><dd>{formatYen(fees)}</dd><dt>純利益</dt><dd>{formatYen(money.items - fees - money.refunded)}</dd></> : null}
      </dl>
    </section>
    <section className={styles.half} aria-label="配達">
      <strong>配達</strong>
      <Courier order={order} />
      <ol className={styles.timeline}>{steps.map(([label, at]) => <li key={label} data-done={at ? '' : undefined}><span>{label}</span><time>{at ? formatClock(at) : DASH}</time></li>)}</ol>
      {order.destination ? <>
        <p className={styles.placeHead}><strong>お届け先</strong>{order.customer?.friendId ? <TextLink inline href={`/friends/detail?id=${encodeURIComponent(order.customer.friendId)}&tab=info`}>友だち情報を見る</TextLink> : null}</p>
        <p className={styles.place}>{order.destination.name}<span>{order.destination.address}</span><span>{order.destination.phone}</span>{order.customerNote ? <span>伝言：{order.customerNote}</span> : null}</p>
        <div className={styles.actions}>
          {order.customer?.friendId ? <Button size="compact" href={`/chats?friend=${encodeURIComponent(order.customer.friendId)}`}><MessageCircle size={16} aria-hidden="true" />トークで連絡</Button> : null}
          {phone ? <Button size="compact" href={`tel:${order.destination.phone.replace(/[^0-9+]/g, '')}`}><Phone size={16} aria-hidden="true" />電話をかける</Button>
            : <CopyTextButton variant="secondary" size="standard" value={order.destination.phone} label="番号をコピー" aria-label="お客さまの電話番号をコピー" />}
        </div>
      </> : null}
    </section>
  </div>
}
