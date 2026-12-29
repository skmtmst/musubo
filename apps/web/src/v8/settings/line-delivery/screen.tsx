'use client'

import { useCallback, useEffect, useState } from 'react'
import { SettingsPage } from '@/components/templates'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import SectionHeader from '@/components/shared/section-header'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { Field } from '@/components/shared/form-controls'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import TimeField from '@/components/shared/time-field-v8'
import Toggle, { ToggleField } from '@/components/shared/toggle'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { lineDeliveryApi, termsFor, type DeliveryFeeMode, type LineDeliverySettings } from '@/lib/api/helpers/line-delivery'
import styles from './line-delivery.module.css'

const yen = (value: number) => `${value.toLocaleString('ja-JP')}円`
/** 配達料の分け方を見せるための例。本当の額は、注文ごとに Uber から届く。 */
const SAMPLE_COST = 900
/** 店の値段から、LINE で出す値段を作る。10円未満は切り上げる。 */
export const linePrice = (price: number, markupPercent: number) => Math.ceil(price * (100 + markupPercent) / 1000) * 10
/** 上乗せでどこまで配達料をまかなえるかを見せるための注文の額（店の値段）。 */
const SAMPLE_ORDER = 3000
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
    ...(value.menus.some((menu) => menu.shown) ? [] : [{ text: '出すメニューがありません' }]),
    ...(value.ratePercent === null ? [{ text: 'musubo の利用料が決まっていません。musubo へお問い合わせください' }] : []),
  ]
}

/** 設定 › 連携 › デリバリー。LINE で注文を受けて、Uber Direct が届ける。 */
export default function LineDeliverySettingsScreen() {
  usePageTitle('デリバリー')
  usePageCrumbs([{ label: '設定', href: '/settings/customer-look' }, { label: '連携', href: '/settings/connections' }])
  const { selectedAccountId } = useAccount()
  const canManage = canManageRole(useStaffRole())
  const lockedReason = usePermissionLockReason(canManage, 'manager')
  const [saved, setSaved] = useState<LineDeliverySettings | null>(null)
  const [draft, setDraft] = useState<LineDeliverySettings | null>(null)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  /** 小数の入力途中（「35.」など）を消さないよう、文字のまま持つ。 */
  const [percentText, setPercentText] = useState('')
  const show = useCallback((data: LineDeliverySettings) => { setSaved(data); setDraft(data); setPercentText(String(data.uberEatsPercent)) }, [])
  const load = useCallback(async () => {
    if (!selectedAccountId) return
    setFailed(false)
    try { const { data } = await lineDeliveryApi.settings(selectedAccountId); show(data) } catch { setFailed(true) }
  }, [selectedAccountId, show])
  useEffect(() => { void load() }, [load])
  const put = (change: Partial<LineDeliverySettings>) => setDraft((now) => now && { ...now, ...change })
  const number = (key: 'prepMinutes' | 'minimumAmount' | 'fee' | 'freeOver' | 'markupPercent') => (event: { target: { value: string } }) => put({ [key]: Number(event.target.value.replace(/[^0-9]/g, '')) })
  const percentOk = !draft?.beatUberEats || uberEatsPercentOk(percentText)
  /** 利用料が高く、どの額でも Uber Eats の方が安くなる時。 */
  const hopeless = !!draft?.beatUberEats && !Number.isFinite(termsFor(SAMPLE_COST, draft).minimum)
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft) || !percentOk
  const save = async () => {
    if (!selectedAccountId || !draft) return
    setBusy(true); setError('')
    try { const { data } = await lineDeliveryApi.save(selectedAccountId, draft); show(data) } catch (cause) { setError(describeApiFailure(cause, '保存')) } finally { setBusy(false) }
  }
  const missing = draft ? missingFor(draft) : []
  const customerPays = !draft || draft.feeMode === 'customer' ? SAMPLE_COST : draft.feeMode === 'included' ? 0 : Math.min(SAMPLE_COST, draft.fee)

  return <SettingsPage layout="narrow-nav" title="デリバリー" help="LINE の中で注文とお支払いを受けて、Uber の配達員が届けます。" navigation={<SettingsInnerNav inline />} readOnlyBand={!canManage} readOnlyNeed="manager"
    saveActions={dirty ? <><Button onClick={() => saved && show(saved)} disabled={busy}>元に戻す</Button><Button variant="primary" busy={busy} disabled={!percentOk} disabledReason={percentOk ? undefined : 'Uber Eats の手数料は 20〜50 で入れてください'} lockedReason={lockedReason} onClick={() => void save()}>保存する</Button></> : undefined}
    saveStatus={error || undefined}>
    {failed ? <ListState kind="error" title="設定を表示できませんでした" onRetry={() => load()} /> : !draft ? <ListState kind="loading" title="設定を読み込んでいます" /> : <div className={styles.body}>
      {missing[0] ? <Card appearance="outlined" layout="vertical" padding="default" gap="tight" aria-label="受け付けを始めるには">
        <SectionHeader title="受け付けを始めるには" />
        <ul className={styles.rows}>{missing.map((item) => <li key={item.text} className={styles.row}><span className={styles.words}>{item.text}</span>{item.action ? <Button size="compact" href={item.action.href}>{item.action.label}</Button> : null}</li>)}</ul>
      </Card> : null}
      <fieldset className={styles.body} disabled={!canManage}>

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
          <div className={styles.field}><Field label="注文の最低額" optional={false} note="LINE で出す値段で数えます"><NumberField aria-label="注文の最低額" unit="円" value={String(draft.minimumAmount)} onChange={number('minimumAmount')} /></Field></div>
        </div>
        <ToggleField checked={draft.beatUberEats} lockedReason={lockedReason} description="同じ値段で売った時の手数料で比べて、お届け先が遠いほど最低額を自動で上げます" onChange={(beatUberEats) => put({ beatUberEats })}>Uber Eats の方が手数料の安い注文は受けない</ToggleField>
        {draft.beatUberEats ? <>
          <div className={styles.fields}><div className={styles.field}><Field label="Uber Eats の手数料（税別）" optional={false} error={percentOk ? undefined : '20〜50 の数字を入れてください'}><NumberField aria-label="Uber Eats の手数料（税別）" unit="%" step="0.1" value={percentText} onChange={(event) => { const { value } = event.target; setPercentText(value); if (uberEatsPercentOk(value)) put({ uberEatsPercent: Number(value) }) }} /></Field></div></div>
          {!percentOk ? null : hopeless ? <Notice tone="warn">この手数料では、どの額の注文も Uber Eats の方が安くなります。数字を確かめるか、この設定をオフにしてください。</Notice>
            : <p className={styles.split}>{[690, 900, 1200, 1500].map((cost) => { const terms = termsFor(cost, draft); return <span key={cost}>Uber の配達料 {yen(cost)} → <strong>{yen(terms.minimum)}</strong> から{terms.freeFrom === null ? '' : `（${yen(terms.freeFrom)}から配達料0円）`}</span> })}</p>}
        </> : null}
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="お客さまの配達料" />
        <RadioCardGroup legend="お客さまの配達料" className={styles.choices}>
          {FEE_MODES.map((mode) => <RadioCard key={mode.value} name="fee" value={mode.value} height="fit" checked={draft.feeMode === mode.value} onChange={() => put({ feeMode: mode.value })} title={mode.title} note={mode.note} />)}
        </RadioCardGroup>
        {draft.feeMode === 'customer' || draft.feeMode === 'included' ? null : <div className={styles.fields}>
          {draft.feeMode === 'free_over' ? <div className={styles.field}><Field label="0円になる額" optional={false}><NumberField aria-label="0円になる額" unit="円" value={String(draft.freeOver)} onChange={number('freeOver')} /></Field></div> : null}
          <div className={styles.field}><Field label={draft.feeMode === 'free_over' ? 'それより少ない時' : 'お客さまの配達料'} optional={false}><NumberField aria-label="お客さまの配達料" unit="円" value={String(draft.fee)} onChange={number('fee')} /></Field></div>
        </div>}
        {draft.feeMode === 'included' ? <p className={styles.split}><span>例：Uber の配達料が {yen(SAMPLE_COST)}、LINE の値段で {yen(linePrice(SAMPLE_ORDER, draft.markupPercent))}（店の値段で {yen(SAMPLE_ORDER)}）の注文の時</span><span>上乗せ <strong>{yen(linePrice(SAMPLE_ORDER, draft.markupPercent) - SAMPLE_ORDER)}</strong></span><span>配達料のうち、お店の負担 <strong>{yen(Math.max(0, SAMPLE_COST - (linePrice(SAMPLE_ORDER, draft.markupPercent) - SAMPLE_ORDER)))}</strong></span></p> : <p className={styles.split}><span>例：Uber の配達料が {yen(SAMPLE_COST)} の時</span><span>お客さま <strong>{yen(customerPays)}</strong></span><span>お店 <strong>{yen(SAMPLE_COST - customerPays)}</strong></span>{draft.feeMode === 'free_over' ? <span>0円の時は、お店 <strong>{yen(SAMPLE_COST)}</strong></span> : null}</p>}
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="出すメニュー" actions={<Button size="compact" href="/restaurant-test/menu">メニューを直す</Button>} />
        <div className={styles.fields}><div className={styles.field}><Field label="店の値段への上乗せ" optional={false}><NumberField aria-label="店の値段への上乗せ" unit="%" value={String(draft.markupPercent)} onChange={number('markupPercent')} /></Field></div></div>
        <ul className={styles.rows}>{draft.menus.map((menu) => <li key={menu.id} className={styles.row}>
          <span className={styles.words}>{menu.name}<small>{menu.alcohol ? 'お酒は出せません' : menu.category}</small></span>
          <span className={styles.price}>{draft.markupPercent > 0 && !menu.alcohol ? <small>店 {yen(menu.price)}</small> : null}{yen(menu.alcohol ? menu.price : linePrice(menu.price, draft.markupPercent))}</span>
          <Toggle label={`${menu.name}をデリバリーに出す`} checked={menu.shown && !menu.alcohol} disabled={menu.alcohol} disabledReason={menu.alcohol ? 'お酒は出せません' : undefined} lockedReason={lockedReason} onChange={(shown) => put({ menus: draft.menus.map((row) => row.id === menu.id ? { ...row, shown } : row) })} />
        </li>)}</ul>
      </Card>

      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader title="お金の流れ" />
        <p className={styles.text}>お客さまのお支払いは、お店の Stripe に入ります。musubo の利用料は、商品の代金の {draft.ratePercent ?? '—'}% です。配達料にはかかりません。Uber の配達料は、Uber からお店に請求されます。</p>
      </Card>
      </fieldset>
    </div>}
  </SettingsPage>
}
