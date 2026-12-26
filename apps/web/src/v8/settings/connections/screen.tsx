'use client'

import { Bot, Mail, Plug, ShoppingCart, Store, Table2 } from 'lucide-react'
import { SettingsPage } from '@/components/templates'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import { GoogleMark, InstagramMark } from '@/components/shared/brand-marks'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import ConnectionList, { type ConnectionGroup } from './list'
import styles from './connections.module.css'

const on = (label = '接続済み') => ({ label, tone: 'success' as const })
const off = { label: '未接続', tone: 'neutral' as const }
const groups: ConnectionGroup[] = [
  { title: 'SNS・口コミ・メール', rows: [
    { key: 'google', name: 'Google ビジネス', note: '口コミに返信し、営業時間を取り込みます', mark: <GoogleMark />, href: '/settings/sns?service=google', state: on() },
    { key: 'instagram', name: 'Instagram', note: 'DM を受信箱で読んで返します', mark: <InstagramMark />, href: '/settings/sns?service=instagram', state: off },
    { key: 'mail', name: 'メール', note: 'お店に届くメールを受信箱で読みます', mark: <Mail size={20} aria-hidden="true" />, href: '/settings/sns?service=mail', state: off },
  ] },
  { title: '予約サイト・ネットショップ', rows: [
    { key: 'media', name: '予約サイト・グルメ媒体', note: '食べログや一休などの予約を取り込みます', mark: <Store size={20} aria-hidden="true" />, href: '/settings/booking-media', state: on('3つ接続済み') },
    { key: 'ec', name: 'ネットショップ', note: '注文と会員の情報を取り込みます', mark: <ShoppingCart size={20} aria-hidden="true" />, href: '/ec-commerce', state: off },
  ] },
  { title: 'AI・ほかのサービス', rows: [
    { key: 'ai', name: 'AI（Claude・ChatGPT）', note: '話しかけるだけで、画面の入力が進みます', mark: <Bot size={20} aria-hidden="true" />, href: '/settings/ai-connect', state: off },
    { key: 'sheets', name: 'Google スプレッドシート', note: '友だちとフォームの回答を書き出します', mark: <Table2 size={20} aria-hidden="true" />, href: '/webhooks?tab=sheets', state: on() },
    { key: 'other', name: 'ほかのサービス', note: 'Webhook や API で、ほかの仕組みとつなぎます', mark: <Plug size={20} aria-hidden="true" />, href: '/webhooks', state: on('6つ接続済み') },
  ] },
]

/** 設定 › 連携。つなげる物を1つの画面で見渡す入口。 */
export default function ConnectionsScreen() {
  usePageTitle('連携')
  usePageCrumbs([{ label: '設定', href: '/settings/customer-look' }])
  return (
    <SettingsPage layout="narrow-nav" title="連携" help="ほかのサービスとつなぎます。押すと、つなぎ方と今の状態が見られます。" navigation={<SettingsInnerNav inline />}>
      <div className={styles.body}><ConnectionList groups={groups} /></div>
    </SettingsPage>
  )
}
