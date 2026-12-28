'use client'

import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import SectionHeader from '@/components/shared/section-header'
import { PageFrame } from '@/components/templates/page-frame'
import { OpsHead } from '@/v8/ops/public/shell/index'
import LinkRow from './link-row'
import RewardMonths from './reward-months'
import RewardStats from './reward-stats'
import { useAgencyHome } from './use-agency-home'
import { baseWord, periodWord } from './words'
import styles from './agency.module.css'

export default function AgencyRewards() {
  const { home, failed, load } = useAgencyHome()
  return <PageFrame kind="detail" standalone>
    <OpsHead title="報酬" description="月の終わりで締めて、翌月5日に金額が決まり、翌々月の末にお支払いします。" band={home ? <RewardStats summary={home.summary} /> : undefined} />
    {failed ? <ListState kind="error" title="報酬を表示できませんでした" onRetry={() => load()} />
      : !home ? <ListState kind="loading" title="報酬を読み込んでいます" />
      : <div className={styles.stack}>
        <Card aria-label="登録リンク" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
          <SectionHeader title="登録リンク" />
          {home.linkActive ? <><LinkRow link={home.link} /><p className={styles.note}>このリンクから申し込んだお店が、あなたの紹介になります。</p></> : <p className={styles.note}>いまは使えません。musubo の担当者にご連絡ください。</p>}
        </Card>
        <Card aria-label="月ごとの報酬" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
          <SectionHeader title="月ごとの報酬" />
          <p className={styles.note}>{`入金の ${home.rate.percent ?? '—'}%・${baseWord(home.rate)}・${periodWord(home.rate)}（金額はすべて税抜き）`}</p>
          <RewardMonths months={home.months} />
        </Card>
      </div>}
  </PageFrame>
}
