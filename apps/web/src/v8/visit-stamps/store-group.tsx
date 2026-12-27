'use client'
import type { ReactNode } from 'react'
import { Plus } from 'lucide-react'
import type { VisitStampCard, VisitStampGroupPolicy, VisitStampReward, VisitStampSettings, VisitStampStoreGroupCard, VisitStampStoreRules } from '@line-crm/shared'
import Button from '@/components/shared/button'
import EditorSurface from '@/components/shared/editor-surface'
import { FieldError } from '@/components/shared/form-controls'
import HelpTip from '@/components/shared/help-tip'
import { RowActions } from '@/components/shared/row-actions'
import TruncatedText from '@/components/shared/truncated-text'
import { canReturnToHqFrom } from '@/lib/hq-return'
import { useStaffIdentity, useStaffRole } from '@/lib/staff-role'
import { formatNumber } from '@/lib/format'
import { slotCount, sortedRewards, stackedCap, type StampSettingField } from './display'
import styles from './visit-stamps.module.css'

/** 店の画面の下書きに使う形。共通の特典の後ろに、この店だけの特典を足す。版は店の決まりの版。 */
export function groupAsCard(group: VisitStampStoreGroupCard, listed: VisitStampCard): VisitStampCard {
  return { ...listed, id: group.id, name: group.name, active: group.active, version: group.store.version, accountIds: [group.store.accountId],
    settings: { ...group.settings, rewards: [...group.settings.rewards, ...group.store.rules.rewards] } }
}
const isShared = (group: VisitStampStoreGroupCard, reward: VisitStampReward) => group.settings.rewards.some(item => item.id === reward.id)
export const shopRewards = (group: VisitStampStoreGroupCard, settings: VisitStampSettings) => settings.rewards.filter(reward => !isShared(group, reward))

/** 保存で送る、店が決める分だけ。 */
export const storeRules = (group: VisitStampStoreGroupCard, settings: VisitStampSettings): VisitStampStoreRules => ({
  mode: settings.mode, amountUnit: settings.amountUnit, maxPerVisit: settings.maxPerVisit, maxStackedStamps: stackedCap(settings), stackingOrder: settings.stackingOrder,
  stampInterval: settings.stampInterval, firstVisitBonus: settings.firstVisitBonus, receiptBonus: settings.receiptBonus, multipliers: settings.multipliers, rankMultipliers: settings.rankMultipliers,
  rewards: shopRewards(group, settings),
})

const yenRange = (policy: VisitStampGroupPolicy) => `${formatNumber(policy.minAmountUnit)}〜${formatNumber(policy.maxAmountUnit)}円`
export const rangeNote = (policy: VisitStampGroupPolicy) => `${yenRange(policy)}で決められます`

export function storeRulesIssue(group: VisitStampStoreGroupCard, settings: VisitStampSettings): { field: StampSettingField; message: string } | null {
  const { policy } = group, cap = policy.maxStampsPerVisit
  if (settings.mode === 'amount' && (settings.amountUnit < policy.minAmountUnit || settings.amountUnit > policy.maxAmountUnit)) return { field: 'amountUnit', message: `${yenRange(policy)}の間で入れてください` }
  if (settings.mode === 'amount' && settings.maxPerVisit > cap) return { field: 'maxPerVisit', message: `${formatNumber(cap)}個までで入れてください` }
  if ((settings.receiptBonus ?? 0) > cap) return { field: 'receiptBonus', message: `${formatNumber(cap)}個までで入れてください` }
  if (shopRewards(group, settings).some(reward => reward.stamps >= slotCount(settings))) return { field: 'rewards', message: `この店だけの特典は、${slotCount(settings) - 1}個までで入れてください` }
  return null
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => <div className={styles.field}><span className={styles.label}>{label}</span><span className={styles.name}>{children}</span></div>

/** 共通カードの中身。決めるのは統括なので、ここでは読むだけ。 */
export function GroupCardWindow({ open, group, expiry, onClose, onOpenHq }: { open: boolean; group: VisitStampStoreGroupCard; expiry: string; onClose: () => void; onOpenHq: (href: string) => void }) {
  const canOpenHq = canReturnToHqFrom(useStaffRole(), '/visit-stamps', false, useStaffIdentity()?.accountScope)
  return (
    <EditorSurface surface="dialog" footerAlign="center" open={open} title="グループ共通のカード" cancelLabel="閉じる" confirmLabel="統括で変える" onCancel={onClose} onConfirm={canOpenHq ? () => onOpenHq(`/hq/visit-stamps/edit?id=${encodeURIComponent(group.id)}`) : undefined}>
      <div className={styles.dialogBody}>
        <Row label="カードの名前"><TruncatedText value={group.name} /></Row>
        <div className={styles.row2}><Row label="マスの数">{`${slotCount(group.settings)} 個`}</Row><Row label="有効期限">{expiry}</Row></div>
        <span className={styles.label}>特典 <HelpTip label="グループ共通のカードの説明">名前・見た目・特典・有効期限は、グループの全部の店で同じです。変えるのは統括の来店スタンプです。</HelpTip></span>
        <div className={styles.rewards}>{sortedRewards(group.settings.rewards).map(reward => (
          <div key={reward.id} className={styles.reward}><span className={styles.count}>{`${reward.stamps} 個`}</span><span className={styles.texts}><span className={styles.name}><TruncatedText value={reward.name} /></span><span className={styles.sub}>この店で使えます</span></span></div>
        ))}</div>
      </div>
    </EditorSurface>
  )
}

/** この店だけの特典。共通の特典と合わせて20個まで。 */
export function ShopRewardFields({ group, settings, locked, saving, error, onEdit, onRemove }: {
  group: VisitStampStoreGroupCard; settings: VisitStampSettings; locked: boolean; saving: boolean; error?: string; onEdit: (reward: VisitStampReward | 'new') => void; onRemove: (reward: VisitStampReward) => void
}) {
  const rewards = sortedRewards(shopRewards(group, settings))
  return (
    <>
      <span className={styles.subWrap}>共通のカードの数がたまると、1枚につき1回使えます。スタンプは減りません。使えるのは、この店だけです。</span>
      {rewards.length ? <div id="stamp-rewards" tabIndex={-1} className={styles.rewards}>{rewards.map(reward => (
        <div key={reward.id} className={styles.reward}>
          <span className={styles.count}>{`${reward.stamps} 個`}</span>
          <span className={styles.texts}><span className={styles.name}><TruncatedText value={reward.name} /></span><span className={styles.sub}>この店だけで使えます</span></span>
          {locked ? null : <RowActions menuButtonProps={{ disabled: saving }} subjectName={reward.name} menuItems={[{ id: 'edit', label: '特典を変更する', disabled: saving, onSelect: () => onEdit(reward) }]} destructiveItem={{ id: 'delete', label: '特典を削除する', onSelect: () => onRemove(reward) }} />}
        </div>
      ))}</div> : null}
      {error ? <FieldError id="stamp-rewards-error">{error}</FieldError> : null}
      {locked || settings.rewards.length >= 20 ? null : <span className={styles.addLine}><Button variant="text" disabled={saving} onClick={() => onEdit('new')}><Plus size={16} aria-hidden="true" />特典を足す</Button></span>}
    </>
  )
}
