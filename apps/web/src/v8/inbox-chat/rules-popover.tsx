'use client'

/*
 * 受信箱ヘッダの「対応ルール」ポップオーバー。
 *
 * 会話確認を中断させないよう別ページへ遷移せず、その場で小窓を開いて
 * 対応マークと自動切替ルールを表示する。担当者・管理者はこの小窓から自分の不在切り替えもできる。
 */
import TextLink from '@/components/shared/text-link'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { useEffect, useRef, useState } from 'react'
import { Settings2 } from 'lucide-react'
import MenuPortal from '@/components/shared/menu-portal'
import IconButton from '@/components/shared/icon-button'
import { api, type SupportMarkListItem } from '@/lib/api'
import { inboxRoutingApi } from '@/lib/api/helpers/gap1'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import RoutingDrawer from './routing-drawer'
import styles from './inbox-chat.module.css'

type Status = 'idle' | 'loading' | 'ready' | 'error'

/** いつ自動で付くか。自動の決まりの名前 → 受信時 → 手動だけ。 */
export function markRuleText(mark: SupportMarkListItem): string {
  if (mark.automationRules.length > 0) return mark.automationRules.map((rule) => rule.name).join('・')
  return mark.autoOnInbound ? '受信したとき自動で付く' : '手動だけ'
}

export default function InboxRulesPopover({ accountId, onRoutingSaved }: { accountId: string | null; onRoutingSaved?: () => void }) {
  const role = useStaffRole()
  const canManage = canManageRole(role)
  const canToggleAway = role !== null && role !== 'viewer'
  const [away, setAway] = useState<boolean | null>(null)
  const [presenceError, setPresenceError] = useState(false)
  const [presenceSaving, setPresenceSaving] = useState(false)
  const [routingOpen, setRoutingOpen] = useState(false)
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  const [marks, setMarks] = useState<SupportMarkListItem[]>([])
  const [retry, setRetry] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inFlightRoutingSavesRef = useRef(new Set<string>())

  useEffect(() => {
    if (!open || !accountId || !canToggleAway) return
    let live = true
    setAway(null)
    setPresenceError(false)
    void Promise.resolve().then(() => inboxRoutingApi.getPresence()).then(
      (result) => { if (live) setAway(result.data.away) },
      () => { if (live) setPresenceError(true) },
    )
    return () => { live = false }
  }, [open, accountId, canToggleAway])

  useEffect(() => {
    if (!open || !accountId) return
    let cancelled = false
    setStatus('loading')
    api.supportMarks.list(accountId).then((res) => {
      if (cancelled) return
      if (res.success) {
        setMarks(res.data)
        setStatus('ready')
      } else {
        setStatus('error')
      }
    }).catch(() => {
      if (!cancelled) setStatus('error')
    })
    return () => { cancelled = true }
  }, [open, accountId, retry])

  return (
    <div ref={wrapRef} className={styles.popWrap}>
      <IconButton
        variant="plain"
        aria-label="対応ルール"
        title="対応ルール"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((now) => !now)}
      >
        <Settings2 aria-hidden size={16} />
      </IconButton>
      <MenuPortal open={open} align="end" getAnchor={() => wrapRef.current} onClose={() => setOpen(false)}>
        <section role="dialog" aria-label="対応ルール" className={styles.pop}>
          <div>
            <p className={styles.popTitle}>対応マークのルール</p>
            <p className={styles.popNote}>友だちの対応マークが自動で付くときの決まりです。会話の対応状況とは別です。</p>
          </div>
          {!accountId ? (
            <p className={styles.popNote}>LINEアカウントを選ぶと表示されます。</p>
          ) : status === 'loading' || status === 'idle' ? (
            <p className={styles.popNote}>読み込んでいます…</p>
          ) : status === 'error' ? (
            <div className={styles.popError}>
              <p>対応ルールを読み込めませんでした。</p>
              <button type="button" className={styles.popLink} onClick={() => setRetry((n) => n + 1)}>もう一度読み込む</button>
            </div>
          ) : marks.length === 0 ? (
            <p className={styles.popNote}>対応マークはまだありません。</p>
          ) : (
            <ul className={styles.popList}>
              {marks.map((mark) => (
                <li key={mark.id} className={styles.popRow}>
                  <span aria-hidden="true" className={styles.dot} style={{ backgroundColor: mark.color }} />
                  <span className={styles.popName}>{mark.name}</span>
                  <span className={styles.popRule} title={markRuleText(mark)}>{markRuleText(mark)}</span>
                </li>
              ))}
            </ul>
          )}
          {accountId && canToggleAway ? (
            <>
              {presenceError ? <Notice tone="danger">不在の状態を確認できませんでした。</Notice> : null}
              {away !== null ? (
                <Button
                  variant="secondary"
                  busy={presenceSaving}
                  disabled={presenceSaving}
                  onClick={() => {
                    setPresenceSaving(true)
                    setPresenceError(false)
                    void Promise.resolve()
                      .then(() => inboxRoutingApi.presence(!away))
                      .then(
                        (result) => setAway(result.data.away),
                        () => setPresenceError(true),
                      )
                      .finally(() => setPresenceSaving(false))
                  }}
                >
                  {away ? '不在を解除する' : '不在にする'}
                </Button>
              ) : null}
            </>
          ) : null}
          <TextLink inline tone="menu" href="/tags?tab=marks">対応マークの設定を開く</TextLink>
          {canManage && accountId ? <button type="button" className={styles.popLink} onClick={() => { setOpen(false); setRoutingOpen(true) }}>割り当てと返事の期限</button> : null}
        </section>
      </MenuPortal>
      {canManage && accountId ? <RoutingDrawer accountId={accountId} open={routingOpen} inFlightSaves={inFlightRoutingSavesRef.current} onClose={() => setRoutingOpen(false)} onSaved={() => onRoutingSaved?.()} /> : null}
    </div>
  )
}
