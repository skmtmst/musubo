'use client'
import { useState } from 'react'
import type { VisitStampGroupCandidate, VisitStampGroupPolicy, VisitStampTransferMode } from '@line-crm/shared'
import Checkbox from '@/components/shared/checkbox'
import EditorSurface from '@/components/shared/editor-surface'
import { FieldError } from '@/components/shared/form-controls'
import HelpTip from '@/components/shared/help-tip'
import NumberInput from '@/components/shared/number-field'
import Radio from '@/components/shared/radio'
import { formatNumber } from '@/lib/format'
import styles from './visit-stamps.module.css'
import group from './group.module.css'

export const DEFAULT_POLICY: VisitStampGroupPolicy = { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 }
const digits = (text: string) => Number(text.replace(/[^\d]/g, '')) || 0

export function policyIssue(policy: VisitStampGroupPolicy): { field: 'range' | 'cap'; message: string } | null {
  if (policy.minAmountUnit < 1 || policy.maxAmountUnit < 1) return { field: 'range', message: '1円以上で入れてください' }
  if (policy.minAmountUnit > policy.maxAmountUnit) return { field: 'range', message: '左の金額を、右の金額以下にしてください' }
  if (policy.maxStampsPerVisit < 1 || policy.maxStampsPerVisit > 10_000) return { field: 'cap', message: '1〜10,000個で入れてください' }
  return null
}
/** 設定の一覧に出す、範囲の1行。 */
export const policyText = (policy: VisitStampGroupPolicy) => [
  `${formatNumber(policy.minAmountUnit)}〜${formatNumber(policy.maxAmountUnit)}円で1個`, ...(policy.allowVisitMode ? [] : ['会計の金額だけ']),
  `1回${formatNumber(policy.maxStampsPerVisit)}個まで`, policy.allowStoreRewards ? '店だけの特典も可' : '店だけの特典は不可'].join('・')

/** 店が決めてよいたまり方の範囲。 */
export function EarnRange({ policy, onChange, locked, issue }: { policy: VisitStampGroupPolicy; onChange: (patch: Partial<VisitStampGroupPolicy>) => void; locked: boolean; issue: ReturnType<typeof policyIssue> }) {
  return (
    <>
      <span className={styles.label}>1個にする金額 <HelpTip label="店が決めてよい範囲の説明">たまり方は店ごとに決めます。店による差が大きくなりすぎないよう、決めてよい範囲を選びます。</HelpTip></span>
      <div className={styles.row2}>
        <NumberInput numericText unit="円から" aria-label="いちばん安い金額" value={formatNumber(policy.minAmountUnit)} readOnly={locked} invalid={issue?.field === 'range'} aria-describedby={issue?.field === 'range' ? 'group-range-error' : undefined} onChange={e => onChange({ minAmountUnit: digits(e.target.value) })} />
        <NumberInput numericText unit="円まで" aria-label="いちばん高い金額" value={formatNumber(policy.maxAmountUnit)} readOnly={locked} invalid={issue?.field === 'range'} aria-describedby={issue?.field === 'range' ? 'group-range-error' : undefined} onChange={e => onChange({ maxAmountUnit: digits(e.target.value) })} />
      </div>
      {issue?.field === 'range' ? <FieldError id="group-range-error">{issue.message}</FieldError> : null}
      <Checkbox checked={policy.allowVisitMode} disabled={locked} onCheckedChange={allowVisitMode => onChange({ allowVisitMode })}>来店1回で1個にすることも選べる</Checkbox>
      <Checkbox checked={policy.allowStoreRewards} disabled={locked} onCheckedChange={allowStoreRewards => onChange({ allowStoreRewards })}>店が、その店だけの特典を足せる</Checkbox>
      <span className={styles.label}>1回に押せる数の上限（倍率・ボーナスを入れて）</span>
      <NumberInput numericText unit="個まで" aria-label="1回に押せる数の上限" value={formatNumber(policy.maxStampsPerVisit)} readOnly={locked} invalid={issue?.field === 'cap'} aria-describedby={issue?.field === 'cap' ? 'group-cap-error' : undefined} onChange={e => onChange({ maxStampsPerVisit: digits(e.target.value) })} />
      {issue?.field === 'cap' ? <FieldError id="group-cap-error">{issue.message}</FieldError> : null}
    </>
  )
}

/** このカードを使う店。ほかの共通カードを使う店は、先に外してもらう。 */
export function JoinStores({ stores, joined, cardId, onToggle, locked, error }: {
  stores: Array<VisitStampGroupCandidate & { name: string }>; joined: string[]; cardId: string | null; onToggle: (store: VisitStampGroupCandidate & { name: string }, on: boolean) => void; locked: boolean; error?: string
}) {
  const stateText = (store: VisitStampGroupCandidate) => store.state === 'group' ? store.cardId === cardId ? '使用中' : `${store.cardName}を使用中` : store.state === 'own' ? 'いまは店だけのカード' : 'カードなし'
  return (
    <>
      <span className={styles.subWrap}>選んだ店のお客さまは、同じカードでためて使えます。</span>
      <div className={group.storeList}>{stores.map(store => (
        <div key={store.accountId} className={group.storeRow}>
          <Checkbox checked={joined.includes(store.accountId)} disabled={locked} lockedReason={store.state === 'group' && store.cardId !== cardId ? '先に、いまの共通カードから外してください' : undefined} onCheckedChange={on => onToggle(store, on)}>{store.name}</Checkbox>
          <span className={styles.subWrap}>{stateText(store)}</span>
        </div>
      ))}</div>
      {error ? <FieldError id="group-stores-error">{error}</FieldError> : null}
    </>
  )
}

/** 店だけのカードがある店を足す時の確かめ。今の数を持っていくかを決める。 */
export function SwitchCardDialog({ store, to, onClose, onConfirm }: { store: { name: string; people: number } | null; to: string; onClose: () => void; onConfirm: (mode: VisitStampTransferMode) => void }) {
  const [move, setMove] = useState(true)
  return (
    <EditorSurface surface="dialog" footerAlign="center" open={store !== null} title={`${store?.name ?? ''}を足しますか`} confirmLabel="足す" onCancel={onClose} onConfirm={() => onConfirm(move ? 'move' : 'zero')}>
      <div className={styles.dialogBody}>
        <p className={styles.subWrap}>{`${store?.name ?? ''}のお客さまのカードが「${to}」に替わります。いま貼っている店頭のQRは、そのまま使えます。`}</p>
        <div className={styles.field}><span className={styles.label}>{`いままでの数（${formatNumber(store?.people ?? 0)}人）`}</span>
          <div className={styles.radio} role="radiogroup" aria-label="いままでの数">
            <Radio name="stamp-move" checked={move} onChange={() => setMove(true)}>共通のカードへ移す</Radio>
            {move ? <span className={group.moveNote}>使い終わった特典も引き継ぎます。同じ個数の特典を、二度は使えません。</span> : null}
            <Radio name="stamp-move" checked={!move} onChange={() => setMove(false)}>移さず、0個から始める</Radio>
          </div>
        </div>
      </div>
    </EditorSurface>
  )
}
