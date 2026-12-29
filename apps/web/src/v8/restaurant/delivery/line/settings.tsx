'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import SectionHeader from '@/components/shared/section-header'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import TimeField from '@/components/shared/time-field-v8'
import { ToggleField } from '@/components/shared/toggle'
import { customerFee, freeOverFloor, type DeliveryFeeMode, type LineDeliverySettings } from '@/lib/api/helpers/line-delivery'
import { lowMenus, raiseToFloor, yen } from './prices'
import styles from './line.module.css'

/** 比べる相手の手数料。20〜50%、0.1% きざみ。 */
export const uberEatsPercentOk = (value: string) => /^\d{2}(\.\d)?$/.test(value) && Number(value) >= 20 && Number(value) <= 50
const FEE_MODES: Array<{ value: DeliveryFeeMode; title: string; note: string }> = [
  { value: 'included', title: '0円', note: '商品の値段に含めます' },
  { value: 'customer', title: 'お客さまが全額', note: 'Uber の配達料を、そのままいただきます' },
  { value: 'fixed', title: '決まった額', note: '残りはお店が払います' },
  { value: 'free_over', title: '○円以上は0円', note: '0円の時は、お店が全額払います' },
]

/** 受け付けを始める前に足りない物。上から順に1つずつ片づけられるように出す。 */
export function missingFor(value: LineDeliverySettings): Array<{ text: string; action?: { label: string; href: string } }> {
  return [
    ...(value.uberDirect ? [] : [{ text: 'Uber Direct がつながっていません', action: { label: '連携を開く', href: '/settings/connections' } }]),
    ...(value.payments ? [] : [{ text: 'カードのお支払いがつながっていません', action: { label: '連携を開く', href: '/settings/connections' } }]),
    ...(value.legalNotice ? [] : [{ text: '特定商取引法に基づく表示がありません', action: { label: '登録する', href: '/booking/menus?tab=payments' } }]),
    ...(value.store?.address && value.store.phone ? [] : [{ text: 'お店の住所か電話番号がありません', action: { label: '入れる', href: '/settings/customer-look' } }]),
    ...(value.menus.some((menu) => menu.shown) ? [] : [{ text: '出すメニューがありません', action: { label: '選ぶ', href: '/restaurant-test/delivery?view=menu' } }]),
    ...(value.ratePercent === null ? [{ text: 'musubo の利用料が決まっていません。musubo へお問い合わせください' }] : []),
  ]
}

/** デリバリー › 設定。受け付け・お客さまの配達料・比べる Uber Eats の条件。 */
export default function LineSettingsForm({ draft, put, lockedReason, onPercentOk }: { draft: LineDeliverySettings; put: (change: Partial<LineDeliverySettings>) => void; lockedReason?: string; onPercentOk: (ok: boolean) => void }) {
  /** 小数の入力途中（「35.」など）を消さないよう、文字のまま持つ。 */
  const [percentText, setPercentText] = useState(String(draft.uberEatsPercent))
  const percentOk = uberEatsPercentOk(percentText)
  const number = (key: 'prepMinutes' | 'costLimit' | 'fee' | 'freeOver' | 'uberEatsMarkup' | 'uberEatsAdPercent') => (event: { target: { value: string } }) => put({ [key]: Number(event.target.value.replace(/[^0-9]/g, '')) })
  const missing = missingFor(draft)
  const low = lowMenus(draft)
  const freeFrom = draft.feeMode === 'free_over' ? freeOverFloor(draft.menus, draft) : 0
  const freeOk = draft.freeOver >= freeFrom
  const customerPays = customerFee(draft)
  return <>
      {missing[0] ? <Card appearance="outlined" layout="vertical" padding="default" gap="tight" aria-label="受け付けを始めるには">
        <SectionHeader title="受け付けを始めるには" />
        <ul className={styles.rows}>{missing.map((item) => <li key={item.text} className={styles.row}><span className={styles.words}>{item.text}</span>{item.action ? <Button size="compact" href={item.action.href}>{item.action.label}</Button> : null}</li>)}</ul>
      </Card> : null}
      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="受け付け" />
        <ToggleField checked={draft.accepting} disabled={missing.length > 0 && !draft.accepting} lockedReason={lockedReason} description="オフの間は「ただいま受け付けていません」と出ます" onChange={(accepting) => put({ accepting })}>LINE で注文を受ける</ToggleField>
        {draft.store ? <p className={styles.split}><span>受け取りのお店</span><strong>{draft.store.name}</strong><span>{draft.store.address ?? '住所がありません'}</span></p> : null}
        <RadioCardGroup legend="受け付ける時間" legendVisible className={styles.choices}>
          <RadioCard name="hours" value="business" height="fit" checked={draft.hoursMode === 'business'} onChange={() => put({ hoursMode: 'business' })} title="営業時間と同じ" />
          <RadioCard name="hours" value="custom" height="fit" checked={draft.hoursMode === 'custom'} onChange={() => put({ hoursMode: 'custom' })} title="時間を決める" />
        </RadioCardGroup>
        {draft.hoursMode === 'custom' ? <div className={styles.fields}>
          <div className={styles.field}><Field label="はじまり" optional={false}><TimeField aria-label="はじまり" value={draft.opensAt} onChange={(opensAt) => put({ opensAt })} /></Field></div>
          <div className={styles.field}><Field label="おわり" optional={false}><TimeField aria-label="おわり" value={draft.closesAt} onChange={(closesAt) => put({ closesAt })} /></Field></div>
        </div> : null}
        <div className={styles.fields}>
          <div className={styles.field}><Field label="料理の準備" optional={false}><NumberField aria-label="料理の準備" unit="分" value={String(draft.prepMinutes)} onChange={number('prepMinutes')} /></Field></div>
          <div className={styles.field}><Field label="お届けする範囲" optional={false} note="Uber の配達料がこの額まで"><NumberField aria-label="お届けする範囲" unit="円まで" value={String(draft.costLimit)} onChange={number('costLimit')} /></Field></div>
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
        <p className={styles.split}><span>一番遠い所（Uber の配達料 {yen(draft.costLimit)}）の時</span><span>お客さま <strong>{yen(customerPays)}</strong></span><span>お店 <strong>{yen(draft.costLimit - customerPays)}</strong></span>{draft.feeMode === 'free_over' ? <span>0円の時は、お店 <strong>{yen(draft.costLimit)}</strong></span> : null}</p>
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="くらべる Uber Eats の条件" />
        <p className={styles.text}>値段の「最低」と、「利益」の画面の計算に使います。</p>
        <div className={styles.fields}>
          <div className={styles.field}><Field label="手数料（税別）" optional={false} error={percentOk ? undefined : '20〜50 の数字を入れてください'}><NumberField aria-label="Uber Eats の手数料（税別）" unit="%" step="0.1" value={percentText} onChange={(event) => { const { value } = event.target; const ok = uberEatsPercentOk(value); setPercentText(value); onPercentOk(ok); if (ok) put({ uberEatsPercent: Number(value) }) }} /></Field></div>
          <div className={styles.field}><Field label="値段の上乗せ" optional={false} note="店の値段より何%高いか"><NumberField aria-label="Uber Eats での上乗せ" unit="%" value={String(draft.uberEatsMarkup)} onChange={number('uberEatsMarkup')} /></Field></div>
          <div className={styles.field}><Field label="広告と割引の費用" optional={false} note="売上の何%か。「利益」だけに使います"><NumberField aria-label="Uber Eats の広告と割引の費用" unit="%" value={String(draft.uberEatsAdPercent)} onChange={number('uberEatsAdPercent')} /></Field></div>
        </div>
        {low.length > 0 ? <Notice tone="warn" action={<Button size="compact" onClick={() => put({ menus: raiseToFloor(draft) })}>最低に合わせる</Button>}>この設定では、最低より安い料理が {low.length}品 になります。</Notice> : null}
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="お金の流れ" />
        <p className={styles.text}>お客さまのお支払いは、お店の Stripe に入ります。musubo の利用料は、商品の代金の {draft.ratePercent ?? '—'}% です。配達料にはかかりません。Uber の配達料は、Uber からお店に請求されます。</p>
      </Card>
  </>
}
