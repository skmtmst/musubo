import { useState } from 'react'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Checkbox from '@/components/shared/checkbox'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Select from '@/components/shared/select'
import { lineDeliveryApi } from '@/lib/api/helpers/line-delivery'
import type { DeliveryOrderDetailData } from '@/lib/restaurant-delivery-api'
import { formatOrderNumber, formatYen } from '../format'
import styles from './line.module.css'

const REASONS = [{ value: 'missing', label: '料理が足りなかった' }, { value: 'wrong', label: '料理が違っていた' }, { value: 'quality', label: 'こぼれた・冷めていた' }, { value: 'other', label: 'その他' }]

/** お届けした後の返金。料理だけを選ぶか、配達料も入れた全額。 */
export default function RefundDialog({ accountId, detail, onClose, onDone }: { accountId: string; detail: DeliveryOrderDetailData; onClose: () => void; onDone: () => void }) {
  const { order, items } = detail
  const [all, setAll] = useState(false)
  const [picked, setPicked] = useState<number[]>([])
  const [reason, setReason] = useState('missing')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const amount = all ? order.totalAmount : picked.reduce((sum, index) => sum + items[index]!.amount, 0)
  const send = async () => {
    setBusy(true); setError('')
    try { await lineDeliveryApi.refund(accountId, order.id, { items: all ? null : picked, reason }); onDone() } catch (cause) { setError(describeApiFailure(cause, '返金')); setBusy(false) }
  }
  return <Dialog open title="返金する" description={`${formatOrderNumber(order.orderNumber)}のお支払いから返します。お客さまには、トークでお知らせします。返金は取り消せません。`} designWidth={480} cancelLabel="閉じる" confirmVariant="danger" confirmLabel={amount > 0 ? `${formatYen(amount)}を返金する` : '返金する'} confirmDisabled={amount === 0} confirmDisabledReason="返金する料理を選んでください" busy={busy} error={error || undefined} onCancel={onClose} onConfirm={() => void send()}>
    <div className={styles.stack}>
      <RadioCardGroup legend="返金する分" className={styles.stack}>
        <RadioCard name="refund" value="items" height="fit" checked={!all} onChange={() => setAll(false)} title="料理を選ぶ" note="選んだ料理の代金だけを返します" />
        <RadioCard name="refund" value="all" height="fit" checked={all} onChange={() => setAll(true)} title={`全額（${formatYen(order.totalAmount)}）`} note="配達料も返します" />
      </RadioCardGroup>
      {all ? null : <ul className={styles.rows}>{items.map((item, index) => <li key={`${item.name}-${index}`} className={styles.row}><span className={styles.words}><Checkbox checked={picked.includes(index)} onCheckedChange={(on) => setPicked((now) => on ? [...now, index] : now.filter((value) => value !== index))}>{item.name} ×{item.quantity}</Checkbox></span><span className={styles.gain}>{formatYen(item.amount)}</span></li>)}</ul>}
      <Field label="理由" optional={false}><Select aria-label="理由" size="full" value={reason} onChange={setReason} options={REASONS} /></Field>
    </div>
  </Dialog>
}
