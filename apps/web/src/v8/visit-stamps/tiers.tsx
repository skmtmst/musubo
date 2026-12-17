'use client'
import type { VisitStampCard, VisitStampSettings, VisitStampTier } from '@line-crm/shared'
import { VISIT_STAMP_TIERS, VISIT_STAMP_TIER_LABELS } from '@line-crm/shared'
import SegmentedControl from '@/components/shared/segmented'
import NumberInput from '@/components/shared/number-field'
import styles from './visit-stamps.module.css'

/*
 * A22 カードの種類（ノーマル・シルバー・ゴールド）。
 * 種類は「次のカード」のしくみでカードを3枚までつなぐ。種類の札（tier）があるカードだけを種類として扱い、
 * 札の無い「次のカード」は今までどおり別のカードとして選ぶ。
 */

/** 店のカード（ノーマル）から、種類の札があるカードを次へたどった列。種類を使わない店は1枚だけ。 */
export function tierChain(cards: readonly VisitStampCard[], base: VisitStampCard | null): VisitStampCard[] {
  if (!base) return []
  const chain = [base]
  let cursor = base
  while (chain.length < VISIT_STAMP_TIERS.length && cursor.settings.tier && cursor.settings.completion === 'next_card' && cursor.settings.nextCardId) {
    const next = cards.find(card => card.id === cursor.settings.nextCardId)
    if (!next || !next.settings.tier || chain.includes(next)) break
    chain.push(next)
    cursor = next
  }
  return chain
}

/** 種類のカードとして別のカードの候補から外す（種類は「次の種類にする」で選ぶ）。 */
export const isTierCard = (card: VisitStampCard) => card.settings.tier === 'silver' || card.settings.tier === 'gold'

/** 下書きが「次の種類にする」を選んでいるか。次のカードがまだ無いとき（保存で作る）も含む。 */
export function choosesNextTier(settings: VisitStampSettings, nextTierId: string | null): boolean {
  return Boolean(settings.tier) && settings.completion === 'next_card' && (settings.nextCardId ?? null) === nextTierId
}

const baseName = (name: string) => name.replace(/（(?:ノーマル|シルバー|ゴールド)）$/u, '').trim()

/** 次の種類のカードを初めて作るときの中身。前の種類の設定を写し、ゴールしたら同じカードをもう一度にする。 */
export function nextTierInput(name: string, settings: VisitStampSettings, tier: VisitStampTier): { name: string; settings: VisitStampSettings } {
  const copied: VisitStampSettings = { ...settings, tier, completion: 'repeat', nextCardId: null }
  delete copied.upgradeAfterGoals
  return { name: `${baseName(name)}（${VISIT_STAMP_TIER_LABELS[tier]}）`.slice(0, 100), settings: copied }
}

export function TierTabs({ index, available, onSelect }: { index: number; available: number; onSelect: (index: number) => void }) {
  return (
    <div className={styles.tierRow}>
      <span className={styles.label}>カードの種類</span>
      <SegmentedControl aria-label="カードの種類" size="small" equalWidth={false} value={VISIT_STAMP_TIERS[index]}
        onChange={tier => onSelect(VISIT_STAMP_TIERS.indexOf(tier))}
        options={VISIT_STAMP_TIERS.map((tier, i) => ({ value: tier, label: VISIT_STAMP_TIER_LABELS[tier], disabled: i >= available, title: i >= available ? '前の種類で「次の種類にする」を選んで保存すると選べます' : undefined }))} />
    </div>
  )
}

export function UpgradeAfterGoals({ tier, value, disabled, onChange }: { tier: VisitStampTier; value: number; disabled: boolean; onChange: (n: number) => void }) {
  const next = VISIT_STAMP_TIERS[VISIT_STAMP_TIERS.indexOf(tier) + 1]
  if (!next) return null
  return (
    <div className={styles.upgradeRow}>
      <span>{VISIT_STAMP_TIER_LABELS[tier]}を</span>
      <NumberInput aria-label="上がるまでのゴールの回数" note={false} type="number" min={1} max={100} readOnly={disabled} value={value}
        onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 100) onChange(n) }} />
      <span>回ゴールしたら、{VISIT_STAMP_TIER_LABELS[next]}に上がります（上がったら下がりません）</span>
    </div>
  )
}
