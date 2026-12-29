'use client'

import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import SectionHeader from '@/components/shared/section-header'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import TimeField from '@/components/shared/time-field-v8'
import { ToggleField } from '@/components/shared/toggle'
import { customerDeliveryFee as customerFee, deliveryFreeOverFloor as freeOverFloor, deliveryKeepTarget as keepTarget } from '@line-crm/shared'
import type { DeliveryFeeMode, LineDeliverySettings } from '@/lib/api/helpers/line-delivery'
import { lowMenus, raiseToFloor, yen } from './prices'
import styles from './line.module.css'

/** 純利益の目標の割合。店の値段の 50〜100%。 */
export const keepPercentOk = (value: number) => Number.isInteger(value) && value >= 50 && value <= 100
const FEE_MODES: Array<{ value: DeliveryFeeMode; title: string; note: string }> = [
  { value: 'included', title: '0円', note: '商品の値段に含めます' },
  { value: 'customer', title: 'お客さまが全額', note: '配達の料金を、そのままいただきます' },
  { value: 'fixed', title: '決まった額', note: '残りはお店が払います' },
  { value: 'free_over', title: '○円以上は0円', note: '0円の時は、お店が全額払います' },
]

/** 受け付けを始める前に足りない物。上から順に1つずつ片づけられるように出す。 */
function missingFor(value: LineDeliverySettings): Array<{ text: string; action?: { label: string; href: string } }> {
  // お支払いの土台がまだ無い間は、お店が何をしても進まない。押す物を出さない。
  const preparing = !value.payments && !value.legalNotice && value.ratePercent === null
  return [
    ...(preparing ? [{ text: '注文の受け付けは、まだ始められません。先に、メニューと値段を決めておけます' }] : []),
    ...(value.uberDirect ? [] : [{ text: 'Uber Direct がつながっていません', action: { label: '連携を開く', href: '/settings/connections' } }]),
    ...(value.payments || preparing ? [] : [{ text: 'カードのお支払いがつながっていません', action: { label: '連携を開く', href: '/settings/connections' } }]),
    ...(value.legalNotice || preparing ? [] : [{ text: '特定商取引法に基づく表示がありません', action: { label: '登録する', href: '/booking/menus?tab=payments' } }]),
    ...(value.store?.address && value.store.phone ? [] : [{ text: 'お店の住所か電話番号がありません', action: { label: '入れる', href: '/restaurant-test/google' } }]),
    ...(value.menus.some((menu) => menu.shown) ? [] : [{ text: '出すメニューがありません', action: { label: '選ぶ', href: '/restaurant-test/delivery?view=menu' } }]),
    ...(value.ratePercent === null && !preparing ? [{ text: 'musubo の利用料が決まっていません。musubo へお問い合わせください' }] : []),
  ]
}

/** デリバリー › 設定。受け付け・お客さまの配達料・純利益の目標。 */
export default function LineSettingsForm({ draft, put, lockedReason }: { draft: LineDeliverySettings; put: (change: Partial<LineDeliverySettings>) => void; lockedReason?: string }) {
  const number = (key: 'prepMinutes' | 'costLimit' | 'fee' | 'freeOver' | 'keepPercent') => (event: { target: { value: string } }) => put({ [key]: Number(event.target.value.replace(/[^0-9]/g, '')) })
  const missing = missingFor(draft)
  const low = lowMenus(draft)
  const freeFrom = draft.feeMode === 'free_over' ? freeOverFloor(draft.menus, draft) : 0
  const freeOk = draft.freeOver >= freeFrom
  const customerPays = customerFee(draft)
  return <>
      {missing[0] ? <Card appearance="outlined" layout="vertical" padding="default" gap="tight" aria-label="受け付けを始めるには">
        <SectionHeader title="受け付けを始めるには" />
        <ul className={styles.todo}>{missing.map((item) => <li key={item.text} className={styles.todoItem}><span>{item.text}</span>{item.action ? <Button size="compact" href={item.action.href}>{item.action.label}</Button> : null}</li>)}</ul>
      </Card> : null}
      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="受け付け" />
        <ToggleField checked={draft.accepting} disabled={missing.length > 0 && !draft.accepting} lockedReason={lockedReason} description="オフの間は「ただいま受け付けていません」と出ます" onChange={(accepting) => put({ accepting })}>LINE で注文を受ける</ToggleField>
        <ToggleField checked={draft.autoAccept} lockedReason={lockedReason} description="押さなくても受け付けて、お支払いを確定します" onChange={(autoAccept) => put({ autoAccept })}>自動で受け付ける</ToggleField>
        {draft.store ? <p className={styles.split}><span>受け取りのお店</span><strong>{draft.store.name}</strong><span>{draft.store.address ?? '住所がありません'}</span></p> : null}
        <RadioCardGroup legend="受け付ける時間" legendVisible className={`${styles.choices} ${styles.below}`}>
          <RadioCard name="hours" value="business" height="fit" checked={draft.hoursMode === 'business'} onChange={() => put({ hoursMode: 'business' })} title="営業時間と同じ" note="定休日と臨時休業も、そのまま休みになります" />
          <RadioCard name="hours" value="custom" height="fit" checked={draft.hoursMode === 'custom'} onChange={() => put({ hoursMode: 'custom' })} title="時間を決める" note="営業時間の中で、デリバリーの時間だけ変えます" />
        </RadioCardGroup>
        {draft.hoursMode === 'custom' ? <div className={styles.fields}>
          <div className={styles.field}><Field label="はじまり" optional={false}><TimeField aria-label="はじまり" value={draft.opensAt} onChange={(opensAt) => put({ opensAt })} /></Field></div>
          <div className={styles.field}><Field label="おわり" optional={false}><TimeField aria-label="おわり" value={draft.closesAt} onChange={(closesAt) => put({ closesAt })} /></Field></div>
        </div> : null}
        <div className={styles.fields}>
          <div className={styles.field}><Field label="料理の準備" optional={false}><NumberField aria-label="料理の準備" unit="分" value={String(draft.prepMinutes)} onChange={number('prepMinutes')} /></Field></div>
          <div className={styles.field}><Field label="お届けする範囲" optional={false} note="配達の料金がこの額まで"><NumberField aria-label="お届けする範囲" unit="円まで" value={String(draft.costLimit)} onChange={number('costLimit')} /></Field></div>
        </div>
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="お客さまの配達料" />
        <RadioCardGroup legend="お客さまの配達料" className={styles.choices}>
          {FEE_MODES.map((mode) => <RadioCard key={mode.value} name="fee" value={mode.value} height="fit" checked={draft.feeMode === mode.value} onChange={() => put({ feeMode: mode.value })} title={mode.title} note={mode.note} />)}
        </RadioCardGroup>
        {draft.feeMode === 'customer' || draft.feeMode === 'included' ? null : <div className={styles.fields}>
          {draft.feeMode === 'free_over' ? <div className={styles.field}><Field label="0円になる額" optional={false} error={freeOk ? undefined : `${yen(freeFrom)} からにしてください`} note={freeOk && freeFrom ? `${yen(freeFrom)} から選べます` : undefined}><NumberField aria-label="0円になる額" unit="円" value={String(draft.freeOver)} onChange={number('freeOver')} /></Field></div> : null}
          <div className={styles.field}><Field label={draft.feeMode === 'free_over' ? 'それより少ない時' : 'お客さまの配達料'} optional={false}><NumberField aria-label="お客さまの配達料" unit="円" value={String(draft.fee)} onChange={number('fee')} /></Field></div>
        </div>}
        <p className={styles.split}><span>一番遠い所（配達の料金 {yen(draft.costLimit)}）の時</span><span>お客さま <strong>{yen(customerPays)}</strong></span><span>お店 <strong>{yen(draft.costLimit - customerPays)}</strong></span>{draft.feeMode === 'free_over' ? <span>0円の時は、お店 <strong>{yen(draft.costLimit)}</strong></span> : null}</p>
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="純利益の目標" />
        <p className={styles.text}>1品ごとに、この目標に届く値段を「最低」として計算します。材料費は引いていません。</p>
        <div className={styles.fields}>
          <div className={styles.field}><Field label="店の値段の" optional={false} error={keepPercentOk(draft.keepPercent) ? undefined : '50〜100 の数字を入れてください'} note={keepPercentOk(draft.keepPercent) ? `店の値段 1,000円なら ${yen(keepTarget(1000, draft))}` : undefined}><NumberField aria-label="純利益の目標の割合" unit="%" value={String(draft.keepPercent)} onChange={number('keepPercent')} /></Field></div>
        </div>
        {low.length > 0 ? <Notice tone="warn" action={<Button size="compact" onClick={() => put({ menus: raiseToFloor(draft) })}>最低に合わせる</Button>}>この設定では、最低より安い料理が {low.length}品 になります。</Notice> : null}
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="お金の流れ" />
        <p className={styles.text}>お客さまのお支払いは、お店の Stripe に入ります。{draft.ratePercent === null ? 'musubo の利用料は、商品の代金にだけかかります。' : `musubo の利用料は、商品の代金の ${draft.ratePercent}% です。配達料にはかかりません。`}配達の料金は、Uber からお店に請求されます。</p>
      </Card>
  </>
}
