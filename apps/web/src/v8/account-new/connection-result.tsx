import { Check, CircleAlert, CircleDashed } from 'lucide-react'
import type { LineAccountConnectData } from '@/lib/api'
import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import StatusBadge from '@/components/shared/status-badge'
import type { V06CheckRow } from './check-rows'
import styles from './register.module.css'

const badges = {
  waiting: { title: 'これから', tone: 'neutral' },
  checking: { title: '確認中', tone: 'info' },
  ok: { title: 'OK', tone: 'success' },
  error: { title: '要確認', tone: 'danger' },
} as const

function fixInput(row: V06CheckRow, connection: LineAccountConnectData | null) {
  if (!connection || row.phase !== 'error') return null
  if (row.key === 'channel') {
    if (!row.detail.includes('シークレット')) return null
    const login = connection.steps.find(step => step.order === 4 && step.state === 'failed')
    const detail = login?.message ?? row.detail
    const fields = login ? ['loginChannelId', 'loginChannelSecret'] : ['channelId', 'channelSecret']
    return { input: login ? 4 : 1, detail, fields: Object.fromEntries(fields.map(field => [field, 'LINEの画面からコピーし直してください。'])) }
  }
  if (row.key === 'provider' || (row.key === 'addUrl' && connection.steps.some(step => step.order === 4 && step.state === 'failed'))) {
    return { input: 4, detail: row.detail, fields: {} }
  }
  if (row.key !== 'webhook') return null
  const webhook = connection.verification?.webhook
  if (webhook?.registeredUrl && webhook.registeredUrl !== webhook.expectedUrl) {
    const detail = 'Webhook URLが違います。musuboのURLを貼り付けて更新してください。'
    return { input: 3, detail, fields: { webhookUrlPasted: detail } }
  }
  if (webhook?.active === false) {
    const detail = 'LINE側で「Webhookの利用」がOFFになっています。ONにしてから、もう一度確かめてください。'
    return { input: 3, detail, fields: { webhookUse: 'LINE側でオンにしてください。' } }
  }
  return null
}

export function ConnectionResult({ rows, connection, checking, passed, onReview }: {
  rows: V06CheckRow[]
  connection: LineAccountConnectData | null
  checking: boolean
  passed: boolean
  onReview: (input: number, errors: Record<string, string>) => void
}) {
  const title = checking ? '接続を確かめています' : passed ? '接続を確かめました'
    : connection ? '確かめられなかった項目があります' : '接続を確かめる'
  const node = checking ? 'Wljpt' : passed ? 'KtI6q' : 'xvUVs'
  return <Card as="section" surface="standard" layout="vertical" className={styles.panel} data-design-node={node}
    contentPadding="var(--tpl-htn-panel-pad)" gap="var(--tpl-htn-panel-gap)" aria-label={title}>
    <h2 data-step-heading tabIndex={-1} className={styles.panelTitle}>{title}</h2>
    <ul className={styles.checkList} aria-live="polite">
      {rows.map(row => {
        const badge = badges[row.phase]
        const fix = fixInput(row, connection)
        return <li key={row.key} className={styles.checkRow} data-phase={row.phase}>
          <span className={styles.checkIcon} aria-hidden="true">
            {row.phase === 'checking' ? <span className={styles.ring} />
              : row.phase === 'ok' ? <Check size={16} />
                : row.phase === 'error' ? <CircleAlert size={16} /> : <CircleDashed size={16} />}
          </span>
          <div className={styles.checkDetail}>
            <strong className={styles.checkTitle}>{row.title}</strong>
            {row.phase === 'error' ? <p className="text-caption">{fix?.detail ?? row.detail}</p> : null}
          </div>
          {fix && !checking ? <Button type="button" onClick={() => onReview(fix.input, fix.fields)}>入力{fix.input}を見直す</Button> : null}
          <StatusBadge tone={badge.tone} dot={false}>{badge.title}</StatusBadge>
        </li>
      })}
    </ul>
  </Card>
}

export function ConnectionAccount({ connection, importFriends, onChangeImport }: {
  connection: LineAccountConnectData
  importFriends: boolean
  onChangeImport: (value: boolean) => void
}) {
  const unavailable = connection.followerImport.capability === 'unavailable'
  return <Card as="section" surface="standard" layout="vertical" contentPadding="var(--tpl-htn-panel-pad)" gap="var(--tpl-htn-panel-gap)">
    <h2 data-step-heading tabIndex={-1} className={styles.panelTitle}>このアカウントを登録します</h2>
    <div className={styles.connectionSummary}>
      <Avatar name={connection.displayName} src={connection.pictureUrl} shape="rounded" size={56} />
      <div><strong>{connection.displayName ?? 'LINE公式アカウント'}</strong><br />{connection.basicId}</div>
    </div>
    <div className={styles.connectionSummary}>
      <strong className={styles.connectionSummaryValue}>友だちの引き継ぎ</strong>
      <span>{unavailable ? 'このアカウントではできません' : importFriends ? 'する' : 'しない'}</span>
      {!unavailable ? <Button type="button" aria-label="友だちの引き継ぎを変更する" onClick={() => onChangeImport(!importFriends)}>変更する</Button> : null}
    </div>
  </Card>
}
