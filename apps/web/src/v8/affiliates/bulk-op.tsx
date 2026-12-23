'use client'
import { formatYen } from '@line-crm/shared';

/*
 * 成果をまとめて操作（★V8-B ：手順1/3「操作を選ぶ」・640幅）。
 * 写し元：app/affiliates/bulk-op-wizard.tsx。手順2「確かめる」・手順3「結果」は、
 * 呼び出し側の確かめ窓・結果の知らせを使う（今と同じ）。
 *
 * 認めない札の補足に「理由を書きます」とは書かない。却下理由の記録は未接続のため。
 */
import { Steps } from '@/components/templates/steps'
import { useState } from 'react'
import { ArrowRight, Check, ListChecks, X } from 'lucide-react'
import Dialog from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { formatNumber } from '@/lib/format'
import styles from './affiliates.module.css'

export type BulkOpChoice = 'approved' | 'rejected'

export interface BulkOpTarget {
  id: string
  displayName: string
  /** 確定済みの報酬額（承認前の未確定成果は null または未設定）。 */
  rewardAmountYen?: number | null
  /** 成果の金額（注文額・成果地点の額。報酬とは区別する）。 */
  conversionValueYen?: number | null
}

export function formatBulkMoneyNote(
  targets: ReadonlyArray<{ rewardAmountYen?: number | null; conversionValueYen?: number | null }>,
): string {
  if (targets.length === 0) return ''
  const allRewardsKnown = targets.every((target) => typeof target.rewardAmountYen === 'number')
  if (allRewardsKnown) {
    const totalReward = targets.reduce((sum, target) => sum + (target.rewardAmountYen ?? 0), 0)
    return `報酬 ${formatYen(totalReward)}`
  }
  const valued = targets.filter((target) => typeof target.conversionValueYen === 'number')
  if (valued.length > 0) {
    const totalValue = valued.reduce((sum, target) => sum + (target.conversionValueYen ?? 0), 0)
    return `成果の金額 ${formatYen(totalValue)}・報酬は認めた時に決まります`
  }
  return '報酬は認めた時に決まります'
}

export interface BulkOpExcludedTarget {
  id: string
  displayName: string
  reasons: string[]
}

export default function BulkOpWizard({
  open,
  targets,
  excludedTargets = [],
  onReselect,
  onClose,
  onChoose,
}: {
  open: boolean
  targets: BulkOpTarget[]
  excludedTargets?: BulkOpExcludedTarget[]
  onReselect: () => void
  onClose: () => void
  onChoose: (choice: BulkOpChoice) => void
}) {
  const [choice, setChoice] = useState<BulkOpChoice>('approved')
  const moneyNote = formatBulkMoneyNote(targets)
  const shownNames = targets.slice(0, 2).map((target) => target.displayName).join('・')
  const restCount = targets.length - Math.min(targets.length, 2)

  const summaryText =
    targets.length > 0
      ? `選択した成果 ${formatNumber(targets.length)} 件：${shownNames}${restCount > 0 ? `ほか${formatNumber(restCount)} 件` : ''}（${moneyNote}）`
      : 'まとめて操作できる成果がありません'

  return (
    <Dialog
      open={open}
      designNode="hadfk"
      designWidth={640}
      layout="continuous"
      title="成果をまとめて操作"
      description="対象を確認してから操作を選んでください"
      onCancel={onClose}
      steps={(
        <Steps
          label="まとめて操作の進み"
          currentKey="choose"
          steps={[
            { key: 'choose', label: '操作を選ぶ', state: 'current' },
            { key: 'confirm', label: '確かめる', state: 'todo' },
            { key: 'result', label: '結果', state: 'todo' },
          ]}
        />
      )}
      footerLead={<span className={styles.dialogStep}>手順 1 / 3</span>}
      cancelLabel="閉じる"
      confirmLabel="実行内容を確認"
      confirmIcon={<ArrowRight size={16} />}
      confirmDisabled={targets.length === 0}
      confirmDisabledReason={targets.length === 0 ? '確認が必要な成果のためまとめて操作できません。行ごとに詳細を確認してください。' : undefined}
      onConfirm={() => { if (targets.length > 0) onChoose(choice) }}
    >
      <div className={styles.bulkBody}>
      {excludedTargets.length > 0 ? (
        <Notice tone="warn">
          {`要確認になった成果 ${formatNumber(excludedTargets.length)} 件を対象から外しました：${excludedTargets
            .map((item) => `${item.displayName}（${item.reasons.join('・')}）`)
            .join('、')}`}
        </Notice>
      ) : null}
      <div className={styles.bulkTargets}>
        <ListChecks size={16} aria-hidden="true" />
        <span className={styles.bulkTargetsText} title={summaryText}>
          {summaryText}
        </span>
        <button type="button" className={styles.linkButton} onClick={onReselect}>選び直す</button>
      </div>
      <RadioCardGroup legend="操作の選択" className={styles.bulkChoices}>
        <RadioCard
          variant="form"
          name="bulk-op-choice"
          value="approved"
          checked={choice === 'approved'}
          onChange={() => setChoice('approved')}
          icon={<Check size={16} aria-hidden="true" />}
          title="認める"
          note="次の締めで報酬に入ります"
        />
        <RadioCard
          variant="form"
          name="bulk-op-choice"
          value="rejected"
          checked={choice === 'rejected'}
          onChange={() => setChoice('rejected')}
          icon={<X size={16} aria-hidden="true" />}
          title="認めない"
          note="報酬に入りません"
        />
      </RadioCardGroup>
      </div>
    </Dialog>
  )
}
