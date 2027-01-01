'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Notice from '@/components/shared/notice'
import { SaveConflictBand, isSaveConflict } from '@/components/shared/save-conflict'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import StatusBadge from '@/components/shared/status-badge'
import { notifySaved } from '@/components/shared/toast'
import { ToggleField } from '@/components/shared/toggle'
import { visitStampsApi, type VisitStampNotificationSettings } from '@/lib/visit-stamps-api'
import styles from './visit-stamps.module.css'

const NOTIFY_TITLE = 'スタンプが増えたら LINE で知らせる'
const NOTIFY_DESCRIPTION = '店ごとに切り替えられます（最初はオフ）。送るたびに LINE の送信枠を 1 通使います。'

function isValidNotificationSettings(value: unknown): value is VisitStampNotificationSettings {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<VisitStampNotificationSettings>
  return (
    typeof item.enabled === 'boolean'
    && typeof item.version === 'number'
    && Number.isSafeInteger(item.version)
    && item.version >= 0
    && Boolean(item.preview)
    && typeof item.preview?.normal === 'string'
    && typeof item.preview?.reward === 'string'
  )
}

type ScopedRecord = {
  accountId: string
  status: 'loading' | 'ready' | 'error'
  saved: VisitStampNotificationSettings | null
}

function isSameAccount(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(left && right && left === right)
}

export interface StampNotificationState {
  saveErrors: ReturnType<typeof useSaveFormErrors>
  status: 'idle' | 'loading' | 'ready' | 'error'
  shownEnabled: boolean
  enabledForPreview: boolean
  preview: VisitStampNotificationSettings['preview'] | null
  saving: boolean
  conflict: boolean
  saveError: string
  reload: () => Promise<void>
  toggle: (next: boolean) => Promise<void>
}

export function useStampNotificationSettings({
  accountId,
  role,
  canManage,
  formatFailure,
}: {
  accountId: string | null
  role: string | null
  canManage: boolean
  formatFailure: (caught: unknown, fallback: string) => string
}): StampNotificationState {
  const saveErrors = useSaveFormErrors()
  const mounted = useRef(true)
  const currentAccount = useRef(accountId)
  currentAccount.current = accountId

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const [record, setRecord] = useState<ScopedRecord | null>(null)
  const [pending, setPending] = useState<{ accountId: string; enabled: boolean } | null>(null)
  const [savingAccount, setSavingAccount] = useState<string | null>(null)
  const [conflictAccount, setConflictAccount] = useState<string | null>(null)
  const [saveFailure, setSaveFailure] = useState<{ accountId: string; text: string } | null>(null)

  const loadSeq = useRef(0)
  const saveSeq = useRef(0)
  const savingLockAccount = useRef<string | null>(null)

  useEffect(() => {
    // 店を切り替えた瞬間に前の店の保存中ロックを解き、遅れて届く返事は世代番号で捨てる。
    if (!isSameAccount(savingLockAccount.current, accountId)) {
      savingLockAccount.current = null
      saveSeq.current += 1
    }
    saveErrors.reset()
  }, [accountId, saveErrors])

  const load = useCallback(async () => {
    if (!mounted.current || !accountId) return
    const targetAccount = accountId
    const seq = ++loadSeq.current
    setRecord(prev =>
      prev && isSameAccount(prev.accountId, targetAccount) && prev.status === 'ready'
        ? prev
        : { accountId: targetAccount, status: 'loading', saved: null },
    )
    setPending(prev => (isSameAccount(prev?.accountId, targetAccount) ? null : prev))
    setSaveFailure(prev => (isSameAccount(prev?.accountId, targetAccount) ? null : prev))
    if (typeof visitStampsApi.notificationSettings !== 'function') {
      if (mounted.current && isSameAccount(currentAccount.current, targetAccount) && seq === loadSeq.current) {
        setRecord({ accountId: targetAccount, status: 'error', saved: null })
      }
      return
    }
    try {
      const res = await visitStampsApi.notificationSettings(targetAccount)
      if (!mounted.current || !isSameAccount(currentAccount.current, targetAccount) || seq !== loadSeq.current) return
      if (!res?.success || !isValidNotificationSettings(res.data)) {
        throw new Error('通知の設定を読み込めませんでした。')
      }
      setRecord({ accountId: targetAccount, status: 'ready', saved: res.data })
      setConflictAccount(prev => (isSameAccount(prev, targetAccount) ? null : prev))
    } catch {
      if (!mounted.current || !isSameAccount(currentAccount.current, targetAccount) || seq !== loadSeq.current) return
      setRecord({ accountId: targetAccount, status: 'error', saved: null })
    }
  }, [accountId])

  useEffect(() => {
    void load()
  }, [load, role])

  const activeRecord = isSameAccount(record?.accountId, accountId) ? record : null
  const status: StampNotificationState['status'] = !accountId
    ? 'idle'
    : activeRecord
      ? activeRecord.status
      : 'loading'
  const saved = activeRecord?.status === 'ready' ? activeRecord.saved : null
  const pendingEnabled = pending && isSameAccount(pending.accountId, accountId) ? pending.enabled : null
  const shownEnabled = pendingEnabled ?? saved?.enabled ?? false
  const saving = isSameAccount(savingAccount, accountId)
  const conflict = isSameAccount(conflictAccount, accountId)
  const saveError = saveFailure && isSameAccount(saveFailure.accountId, accountId) ? saveFailure.text : ''

  const toggle = useCallback(async (next: boolean) => {
    if (!canManage || !accountId) return
    if (isSameAccount(savingLockAccount.current, accountId)) return
    if (!record || !isSameAccount(record.accountId, accountId) || record.status !== 'ready' || !record.saved) return
    if (typeof visitStampsApi.saveNotificationSettings !== 'function') return

    const targetAccount = accountId
    const expectedVersion = record.saved.version
    const seq = ++saveSeq.current
    // 読み込み中の古い GET が後から届いて保存結果を巻き戻さないよう世代を進める。
    loadSeq.current += 1
    savingLockAccount.current = targetAccount
    setSavingAccount(targetAccount)
    setPending({ accountId: targetAccount, enabled: next })
    setConflictAccount(prev => (isSameAccount(prev, targetAccount) ? null : prev))
    setSaveFailure(prev => (isSameAccount(prev?.accountId, targetAccount) ? null : prev))

    try {
      const res = await visitStampsApi.saveNotificationSettings(targetAccount, next, expectedVersion)
      if (!mounted.current || !isSameAccount(currentAccount.current, targetAccount) || seq !== saveSeq.current) return
      if (!res?.success || !isValidNotificationSettings(res.data)) {
        throw new Error('通知の設定を保存できませんでした。')
      }
      setRecord({ accountId: targetAccount, status: 'ready', saved: res.data })
      setPending(null)
      setConflictAccount(null)
      setSaveFailure(null)
      notifySaved(res.data.enabled ? 'スタンプが増えた時の LINE 通知をオンにしました。' : 'スタンプが増えた時の LINE 通知をオフにしました。')
    } catch (caught) {
      if (!mounted.current || !isSameAccount(currentAccount.current, targetAccount) || seq !== saveSeq.current) return
      // 失敗・競合のどちらでも、スイッチは保存済みの値へ戻す。
      setPending(null)
      if (isSaveConflict(caught)) {
        setConflictAccount(targetAccount)
      } else if (!saveErrors.capture(caught)) {
        setSaveFailure({
          accountId: targetAccount,
          text: formatFailure(caught, '通知の設定を保存できませんでした。もう一度お試しください。'),
        })
      }
    } finally {
      if (isSameAccount(savingLockAccount.current, targetAccount) && seq === saveSeq.current) {
        savingLockAccount.current = null
      }
      if (mounted.current && seq === saveSeq.current) {
        setSavingAccount(prev => (isSameAccount(prev, targetAccount) ? null : prev))
      }
    }
  }, [accountId, canManage, formatFailure, record, saveErrors])

  const enabledForPreview = status === 'ready' && shownEnabled && saved !== null

  return { saveErrors,
    status,
    shownEnabled,
    enabledForPreview,
    preview: enabledForPreview && saved ? saved.preview : null,
    saving,
    conflict,
    saveError,
    reload: load,
    toggle,
  }
}

export function StampNotificationCard({
  state,
  canManage,
  lockedReason,
}: {
  state: StampNotificationState
  canManage: boolean
  lockedReason?: string
}) {
  if (state.status === 'idle') return null

  return (
    <Card
      as="section"
      layout="vertical"
      contentPadding="var(--tpl-e78-card-pad)"
      gap="var(--tpl-e78-card-gap)"
      aria-label={NOTIFY_TITLE}
    >
      {state.status === 'ready' ? (
        <>
          <SaveErrorScope errors={state.saveErrors}>
            <SaveErrorField names={['enabled']}>
              <ToggleField
                checked={state.shownEnabled}
                disabled={!canManage || state.saving}
                disabledReason={state.saving ? '保存しています' : undefined}
                lockedReason={lockedReason}
                onChange={next => void state.toggle(next)}
                description={NOTIFY_DESCRIPTION}
              >
                {NOTIFY_TITLE}
              </ToggleField>
            </SaveErrorField>
          </SaveErrorScope>
          {state.conflict ? (
            <SaveConflictBand
              reloadVariant="secondary"
              title="ほかの人が通知の設定を先に保存しました"
              description="最新の設定を読み込んでから、もう一度切り替えてください。"
              onReload={() => void state.reload()}
            />
          ) : null}
          {state.saveError ? (
            <Notice tone="danger" role="alert" heading="通知の設定を保存できませんでした">
              {state.saveError}
            </Notice>
          ) : null}
          {state.preview ? (
            <>
              <div className={styles.rewards}>
                <div className={styles.reward}>
                  <span className={styles.count}>通常</span>
                  <div className={styles.texts}>
                    <span className={styles.name}>スタンプが増えた時（1回の来店で 1 通）</span>
                    <p className={styles.subWrap}>{state.preview.normal}</p>
                  </div>
                </div>
                <div className={styles.reward}>
                  <span className={styles.count}>特典</span>
                  <div className={styles.texts}>
                    <span className={styles.name}>特典に届いた時（通常の文と重ねず、この 1 通だけ送る）</span>
                    <p className={styles.subWrap}>{state.preview.reward}</p>
                  </div>
                </div>
              </div>
              <p className={styles.subWrap}>オフの店と、押印を取り消した時は送りません。</p>
            </>
          ) : null}
        </>
      ) : state.status === 'error' ? (
        <>
          <div className={styles.sectionHead}>
            <div className={styles.texts}>
              <span className={styles.name}>{NOTIFY_TITLE}</span>
              <p className={styles.subWrap}>{NOTIFY_DESCRIPTION}</p>
            </div>
            <StatusBadge tone="warning">状態が分かりません</StatusBadge>
          </div>
          <Notice
            tone="danger"
            role="alert"
            heading="通知の設定を読み込めませんでした"
            action={<Button onClick={() => void state.reload()}>もう一度読み込む</Button>}
          >
            いまオンかオフか分からないため、切り替えを止めています。
          </Notice>
        </>
      ) : (
        <div className={styles.sectionHead}>
          <div className={styles.texts}>
            <span className={styles.name}>{NOTIFY_TITLE}</span>
            <p className={styles.subWrap}>{NOTIFY_DESCRIPTION}</p>
          </div>
          <StatusBadge tone="neutral">確認中</StatusBadge>
        </div>
      )}
    </Card>
  )
}
