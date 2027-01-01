'use client'

/*
 * ★V8 友だち追加URLの決まり 作る 完了（有効にした）（Pencil ）。
 * 有効にしたあとに出る面。読み直しはしない——有効にしたときの設定名・順番・知らせのつながりをそのまま出す。
 * 頭（題・手順の輪・説明）は型の PageHeading、真ん中に完了のカードを1枚。
 */
import { Steps } from '@/components/templates/steps'
import { Activity, Check, Link2, List } from 'lucide-react'
import { PageFrame, PageHeading } from '@/components/templates/page-frame'
import Button from '@/components/shared/button'
import { PUBLISH_STEPS, editStepHref } from './flow'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import styles from './publish.module.css'

export default function FriendAddDoneV8({ ruleId, ruleName, routeNames, priority, slackConnected }: {
  /** 済んだ段を押したときに、同じ初回案内の作る画面のその段へ戻る。 */
  ruleId?: string | null
  ruleName: string
  routeNames: string[]
  priority: number
  slackConnected: boolean | null
}) {
  const router = useRouter()
  return (
    <PageFrame kind="create" boardId="e0FD1J">
      <PageHeading
        title="初回案内を作る"
        steps={<Steps label="初回案内の作る手順" steps={PUBLISH_STEPS.map((label, index) => ({ label, state: 'done' as const, onSelect: ruleId ? () => router.push(editStepHref(ruleId, index)) : undefined }))} />}
        help={`名前：${ruleName}`}
      />
      <div className={styles.doneBody}>
        <section className={styles.doneCard} aria-label="有効化の完了">
          <span className={styles.doneMark} aria-hidden="true"><Check size={20} /></span>
          <h2 className={styles.doneTitle}>「{ruleName}」を有効にしました</h2>
          <p className={styles.doneDesc}>
            {routeNames.length > 0 ? `${routeNames.join('・')}から` : ''}友だち追加した人に、すぐ案内が届きます。止めたいときは、一覧の「…」から止められます。
          </p>
          <dl className={styles.doneRows}>
            <div className={styles.doneRow}>
              <dt>順番</dt>
              <dd>{priority}番目</dd>
            </div>
            <div className={styles.doneRow}>
              <dt>失敗の知らせ</dt>
              <dd>Slack{slackConnected === true ? '（接続済み）' : slackConnected === false ? '（未接続）' : ''}</dd>
            </div>
          </dl>
          <div className={styles.doneActions}>
            <Button href="/inflow-links/common/rules"><List size={16} aria-hidden="true" />一覧へ戻る</Button>
            <Button href="/inflow-links"><Link2 size={16} aria-hidden="true" />友だち追加URLを見る</Button>
            <Button href="/inflow-links/common/runs" variant="primary"><Activity size={16} aria-hidden="true" />実行結果を見る</Button>
          </div>
        </section>
      </div>
    </PageFrame>
  )
}
