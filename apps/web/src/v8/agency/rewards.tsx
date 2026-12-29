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
import { baseWord, monthOnly, nextTier, periodWord, rateWord } from './words'
import styles from './agency.module.css'

export default function AgencyRewards() {
  const { home, failed, load } = useAgencyHome()
  const next = home && !home.upcoming ? nextTier(home.rate, home.now.active) : null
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
          <p className={styles.note}>{home.now.percent == null ? '報酬の条件は、まだ決まっていません。決まると、ここに出ます。' : `今月は、入金の ${home.now.percent}%・${baseWord(home.rate)}・${periodWord(home.rate)}（金額はすべて税抜き）`}</p>
          {next ? <p className={styles.next}>{`毎月1日に、契約中の紹介が ${next.from} 社以上なら、その月は ${next.percent}% になります。今月は ${home.now.active} 社で計算しています。`}</p> : null}
          {home.upcoming ? <p className={styles.next}>{`${monthOnly(home.upcoming.month)}の入金から、${rateWord(home.upcoming)} に変わります。`}</p> : null}
          <RewardMonths months={home.months} />
        </Card>
      </div>}
  </PageFrame>
}
