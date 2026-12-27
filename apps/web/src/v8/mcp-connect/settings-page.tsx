'use client'

import { ArrowRight } from 'lucide-react'
import { SettingsPage } from '@/components/templates'
import { CONNECTION_CRUMBS } from '@/components/layout/connection-crumbs'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import Card, { CardHeader } from '@/components/shared/card'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useStaffRole } from '@/lib/staff-role'
import McpConnectionsSection from './section'
import styles from './section.module.css'

/** AIへの頼み方の例と、開く画面。初めての人が、何を言えばよいか分かるように出す。 */
const EXAMPLES = [
  ['2名席を6つ作って', '座席・卓管理'],
  ['28日と29日は休みにして', '営業時間'],
  ['雨の日のデザートのお知らせを作って', '一斉配信'],
] as const

/** 設定 › AI とつなぐ。外部連携の画面と同じ接続の一覧を、設定からも開けるようにする。 */
export default function AiConnectSettings({ chosen }: { chosen?: string | null }) {
  usePageTitle('AI とつなぐ')
  usePageCrumbs(CONNECTION_CRUMBS)
  const role = useStaffRole()
  return (
    <SettingsPage
      layout="narrow-nav"
      title="AI とつなぐ"
      help="Claude や ChatGPT に話しかけると、musubo の画面に入力してくれます。保存するのは、いつも人です。"
      navigation={<SettingsInnerNav inline />}
    >
      <div className={styles.page}>
        {role === 'staff' ? <ReadOnlyNotice>AI とつなげるのは、オーナーだけです。つないだ後は、みんなが使えます。</ReadOnlyNotice> : null}
        <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
          <CardHeader title="いつもの AI に、こう頼めます" />
          <ul className={styles.examples}>
            {EXAMPLES.map(([words, screen]) => (
              <li key={words} className={styles.example}><span className={styles.exampleWords}>「{words}」</span><ArrowRight size={16} aria-hidden="true" className={styles.exampleArrow} /><span>{screen}の画面が、入力された形で開きます</span></li>
            ))}
          </ul>
        </Card>
        <McpConnectionsSection place="settings" chosen={chosen} />
      </div>
    </SettingsPage>
  )
}
