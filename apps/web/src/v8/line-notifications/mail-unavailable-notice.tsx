'use client'

import Notice, { NoticeDetailAction } from '@/components/shared/notice'
import TextLink from '@/components/shared/text-link'
import { formatNumber } from '@/lib/format'
import { groupByMailReason } from './operator-words'

const SHOWN_NAMES = 5

/** メールが届かない人の名前と理由。管理画面のお知らせには出ることも一緒に伝える。全員に届くときは何も出さない。 */
export default function MailUnavailableNotice({ people }: {
  people: readonly { name: string; emailUnavailableReason?: string | null }[]
}) {
  const groups = groupByMailReason(people)
  if (groups.length === 0) return null
  const count = groups.reduce((sum, group) => sum + group.names.length, 0)
  return (
    <Notice tone="warn" role="status">
      <p className="text-caption">{`メールが届かない人が ${formatNumber(count)} 人います。管理画面のお知らせには出ます。`}</p>
      {groups.map(({ reason, names }) => (
        <p key={reason} className="text-caption" title={names.join('・')}>
          {`${names.slice(0, SHOWN_NAMES).join('・')}${names.length > SHOWN_NAMES ? ` ほか ${formatNumber(names.length - SHOWN_NAMES)} 人` : ''}：${reason}`}
        </p>
      ))}
      <NoticeDetailAction><TextLink href="/staff">ログインユーザーを見る</TextLink></NoticeDetailAction>
    </Notice>
  )
}
