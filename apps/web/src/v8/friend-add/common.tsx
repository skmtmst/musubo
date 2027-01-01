'use client'

import { useAccount } from '@/contexts/account-context'
import { ENTRY_COMMON_CRUMBS, ENTRY_COMMON_NAME, ENTRY_RULES_PATH, ENTRY_RUNS_PATH } from '@/lib/entry-rule-paths'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import AccountRequiredState from '@/components/shared/account-required-state'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import HelpTip from '@/components/shared/help-tip'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import StatusBadge from '@/components/shared/status-badge'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { DetailPage } from '@/components/templates'
import { deliveryLines, entrySelections } from './entry-rules'
import { EntryRulesSection } from './entry-rules-section'
import { useEntryRules } from './use-entry-rules'
import styles from './entry-rules-section.module.css'

/** 共通（どこから追加しても）の詳細。入口の詳細と同じ形で、URL・QR・数の帯は持たない。 */
export default function EntryCommonV8() {
  const { selectedAccountId, accounts, loading } = useAccount()
  const canEdit = canManageRole(useStaffRole())
  const rules = useEntryRules(selectedAccountId)
  usePageTitle(ENTRY_COMMON_NAME)
  usePageCrumbs(ENTRY_COMMON_CRUMBS)
  const lines = rules.state === 'ready' ? deliveryLines(entrySelections(rules.rules, null), true, {}) : []
  return (
    <DetailPage
      title={ENTRY_COMMON_NAME}
      titleAccessory={<StatusBadge tone="success">いつも動く</StatusBadge>}
      explanation="どの友だち追加URLから来た人にも、ふつうのQRや検索から来た人にも使うあいさつ・シナリオです。入口ごとに変えたい時は、その入口の詳細で決めます。"
      readOnly={!canEdit}
      actions={<>
        <Button href={ENTRY_RUNS_PATH}>実行の記録</Button>
        <PermissionGatedButton allowed={canEdit} variant="primary" href={`${ENTRY_RULES_PATH}?view=new&route=all`}>決まりを作る</PermissionGatedButton>
      </>}
    >
      {!selectedAccountId && !loading ? <AccountRequiredState hasAccounts={accounts.length > 0} /> : (
        <>
          <Card variant="form" gap="normal" aria-labelledby="common-delivery">
            <CardHeader size="stacked" titleId="common-delivery" title="どこから追加した人にも届くもの"
              help={<HelpTip label="どこから追加した人にも届くものの説明">入口の詳細で「共通のあいさつ・シナリオも届ける」を外した入口には届きません。入口ごとの決まりがある時は、順番が先の1つだけが動きます。</HelpTip>} />
            {lines.map((line) => <p key={line} className={styles.value}>{line}</p>)}
            <EntryRulesSection entryId={null} rules={rules} divided={lines.length > 0} />
          </Card>
          <Card variant="form" gap="normal" aria-labelledby="common-unknown">
            <CardHeader size="stacked" titleId="common-unknown" title="入口が分からない人・どの決まりにも当てはまらない人" />
            <ul className={styles.order}>
              <li className={styles.rule}><p className={styles.note}>ふつうのQR・検索・基本の追加URLから来た人は、入口が分かりません。上の「共通の決まり」が動き、無ければ「経路が分からなかった人」の決まり（受け皿）が動きます。</p></li>
              <li className={styles.rule}><p className={styles.note}>入口が分かっている人でも、その入口の決まりも共通の決まりも無い時は、受け皿が動きます。</p></li>
              <li className={styles.rule}><p className={styles.note}>決まりはあっても、曜日・時間や対象の条件に合わない人には、受け皿へ回さず何も届けません。有効期間の外の決まりは、無いものとして数えます。</p></li>
            </ul>
          </Card>
        </>
      )}
    </DetailPage>
  )
}
