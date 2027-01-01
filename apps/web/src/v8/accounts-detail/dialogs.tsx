'use client'
import { OverlayDepthContext, scrollMotion } from '@/components/shared/overlay-utils'
import ImageUploader from '@/components/shared/image-uploader'
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, ShieldCheck } from 'lucide-react'
import type { LineAccount } from '@line-crm/shared'
import { api, ApiError, describeSaveFailure } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { readSessionSnapshot } from '@/lib/session-snapshot'
import Button from '@/components/shared/button'
import { DialogFormRow } from '@/components/shared/dialog-form-row'
import Dialog, { DialogActions, DialogColumns } from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import OtpInput from '@/components/shared/otp-input'
import { TextField } from '@/components/shared/text-field'
import { Field } from '@/components/shared/form-controls'
import { useFormErrors } from '@/lib/use-form-errors'
import StepUpPrompt, { isStepUpRequired, stepUpFailureMessage, type StepUpRequest } from '@/components/step-up-prompt'
import TestRecipientsSetting from '@/components/accounts/test-recipients-setting'
import { ARCHIVE_BLOCKER_MESSAGES, parseCount, type AccountDetailView } from './view'
import styles from './dialogs.module.css'
import { withPermissionFailure } from '@/components/shared/api-error-message'
import NumberInput from '@/components/shared/number-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'


/*
 * ★V8 LINEアカウントの詳細から開く窓（送受信を止める ・資格情報を差し替える ・
 * アーカイブ ・登録の内容を編集する ）。
 *
 * 窓の枠は共通の Dialog。絵の幅・上からの位置は designWidth・designTop で渡す。
 * 中身（帯・入力欄・下の操作）はここで並べる。保存の口・本人確認の流れは今の画面
 * （app/accounts/detail・components/accounts/account-edit-modal）と同じ。
 */

/** 窓の枠。題・右上の×・中身・共通の下の操作。 */
function Frame({ open, node, width, top, title, busy, onCancel, actions, children, leaveGuarded }: {
  open: boolean
  node?: string
  width: number
  top?: number
  title: string
  busy?: boolean
  onCancel: () => void
  actions?: ReactNode
  children: ReactNode
  leaveGuarded?: boolean
}) {
  return (
    <Dialog
      open={open}
      title={title}
      designNode={node}
      designWidth={width}
      designTop={top}
      busy={busy}
      dirty={leaveGuarded ? false : undefined}
      onCancel={onCancel}
      layout="account-inset"
      footer={actions ? <DialogActions padding="none">{actions}</DialogActions> : undefined}
    >
      <div className={styles.body}>{children}</div>
    </Dialog>
  )
}

/** 欄の誤りが描画されたら、先頭へ移動する。通信失敗は上の案内へ残す。 */
function useInvalidFocus(errors: Record<string, string>, ids: Record<string, string>) {
  const idsRef = useRef(ids)
  idsRef.current = ids
  useEffect(() => {
    const key = Object.keys(errors)[0]
    if (!key) return
    // 窓を開いた直後のフォーカス移動より後に、誤りの欄を標的にする。
    const frame = requestAnimationFrame(() => {
      const input = document.getElementById(idsRef.current[key])
      input?.focus()
      input?.scrollIntoView?.({ block: 'center', behavior: scrollMotion() })
    })
    return () => cancelAnimationFrame(frame)
  }, [errors])
}

function ErrorLine({ message }: { message: string }) {
  return message ? <Notice tone="danger" >{message}</Notice> : null
}

/* ------------------------------------------------------------------ */
/* 送受信を止める・再開する。理由は必須。 */

export function StopDialog({ account, inFlightOps: externalOps, onClose, onDone }: {
  account: AccountDetailView | null
  inFlightOps?: Set<string>
  onClose: () => void
  onDone: () => Promise<void> | void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const localOpsRef = useRef(new Set<string>())
  const inFlightOps = externalOps ?? localOpsRef.current
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])
  const currentAccountIdRef = useRef(account?.id ?? null)
  currentAccountIdRef.current = account?.id ?? null
  useEffect(() => { setBusy(false); setError(''); setStepUp(null) }, [account?.id])
  const inputId = useId()
  useInvalidFocus(fieldErrors, { reason: inputId })
  const stopping = account?.isActive ?? true
  const friendCount = account?.stats?.friendCount
  const countKnown = typeof friendCount === 'number' && Number.isSafeInteger(friendCount) && friendCount >= 0

  const close = () => {
    if (busy) return
    setReason('')
    setFieldErrors({})
    setError('')
    onClose()
  }

  const run = async (stepUpToken?: string) => {
    if (!account || busy || (stopping && !countKnown)) return
    const targetId = account.id
    const lockKey = `stop:${targetId}`
    if (inFlightOps.has(lockKey)) return
    const trimmed = reason.trim()
    if (!trimmed) {
      setFieldErrors({ reason: '理由を入れてください。あとから「なぜ止めたか」を追えるようにします。' })
      setError('')
      return
    }
    inFlightOps.add(lockKey)
    setBusy(true)
    setError('')
    try {
      const res = stopping
        ? await api.lineAccounts.deactivate(targetId, trimmed, stepUpToken)
        : await api.lineAccounts.activate(targetId, trimmed, stepUpToken)
      if (!aliveRef.current || currentAccountIdRef.current !== targetId) return
      if (!res.success) throw new Error(res.error)
      setReason('')
      onClose()
      await onDone()
    } catch (caught) {
      if (!aliveRef.current || currentAccountIdRef.current !== targetId) return
      // 大事な操作。本人確認を求められたら窓を立ててやり直す（V-1）。
      if (!stepUpToken && isStepUpRequired(caught)) {
        setStepUp({
          purpose: 'line_account.credentials',
          action: stopping ? 'アカウントの送受信を止める' : 'アカウントの送受信を再開する',
          retry: run,
        })
        return
      }
      // 接続が通らなくて再開できない等の理由は、API の言葉をそのまま見せる。
      setError(withPermissionFailure(caught, describeSaveFailure(caught), 'store'))
    } finally {
      inFlightOps.delete(lockKey)
      if (aliveRef.current && currentAccountIdRef.current === targetId) setBusy(false)
    }
  }

  return (
    <>
      <Frame
        open={account !== null}
        node={stopping ? 'CFAyf' : undefined}
        width={520}
        top={260}
        title={stopping ? `「${account?.name ?? ''}」の送受信を止めますか？` : `「${account?.name ?? ''}」の送受信を再開しますか？`}
        busy={busy}
        onCancel={close}
        actions={<>
          <Button type="button" onClick={close} disabled={busy}>キャンセル</Button>
          <Button type="button" variant={stopping ? 'danger' : 'primary'} onClick={() => void run()} disabled={busy || (stopping && !countKnown)} busy={busy} busyLabel="処理中…">
            {stopping ? '送受信を止める' : '送受信を再開する'}
          </Button>
        </>}
      >
        <Notice tone="warn" presentation="account-note" icon={null}>
          {stopping
            ? '止めているあいだ、配信も受信もしません。予約した配信は送られません。'
            : '再開の前にLINEとの接続を確かめます。止めているあいだに予約していた配信は、自動で送り直しません。'}
        </Notice>
        {stopping && (countKnown ? <p className="text-body">登録されている友だち：{friendCount.toLocaleString('ja-JP')}人</p> : <Notice tone="warn">
          友だちの人数を確認できません。読み直してから停止してください。
          <Button type="button" variant="secondary" busyLabel="読み込んでいます…" widthReserve="idle" disabled={busy} onClick={() => { close(); return onDone() }}>読み直す</Button>
        </Notice>)}
        <Field label={stopping ? '止める理由（必須）' : '再開する理由（必須）'} htmlFor={inputId} error={fieldErrors.reason}>
          <SaveErrorField names={["reason"]}><TextField
            id={inputId}
            maxLength={500}
            placeholder={stopping ? '例：乗り換えの準備のため' : '例：接続を直したので再開する'}
            value={reason}
            onChange={(event) => { setReason(event.target.value); setFieldErrors({}) }}
            disabled={busy}
          /></SaveErrorField>
        </Field>
        <ErrorLine message={error} />
      </Frame>
      {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)} onClose={() => setStepUp(null)} />}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* アーカイブ。理由は任意。本人確認は窓の中で済ませる。 */

/** アーカイブできない理由（API の blockers）を、運用者の言葉で。 */
function archiveFailureMessage(caught: unknown): string {
  if (caught instanceof ApiError && caught.code === 'LINE_ACCOUNT_ARCHIVE_BLOCKED') {
    const blockers = (caught.data as { blockers?: string[] } | undefined)?.blockers ?? []
    const messages = blockers
      .map((key) => ARCHIVE_BLOCKER_MESSAGES[key])
      .filter((message): message is string => Boolean(message))
    if (messages.length > 0) return messages.join(' / ')
    return 'このアカウントはいまアーカイブできません。止まっているか、既定でないかを確かめてください。'
  }
  return withPermissionFailure(caught, describeSaveFailure(caught), 'store')
}

export function ArchiveDialog({ account, inFlightOps: externalOps, onClose, onDone }: {
  account: LineAccount | null
  inFlightOps?: Set<string>
  onClose: () => void
  onDone: () => Promise<void> | void
}) {
  const [reason, setReason] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const localOpsRef = useRef(new Set<string>())
  const inFlightOps = externalOps ?? localOpsRef.current
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])
  const currentAccountIdRef = useRef(account?.id ?? null)
  currentAccountIdRef.current = account?.id ?? null
  useEffect(() => { setBusy(false); setError('') }, [account?.id])
  const reasonId = useId()
  const secretId = useId()
  const method = readSessionSnapshot()?.stepUpMethod ?? 'totp'
  const ready = method === 'none' || (method === 'totp' ? /^\d{6}$/.test(secret) : secret.length > 0)

  const close = () => {
    if (busy) return
    setReason('')
    setSecret('')
    setError('')
    onClose()
  }

  /* 6桁目が入った瞬間にも送る（entered）。送っている間は二重に送らない。 */
  const run = async (entered?: string) => {
    const value = entered ?? secret
    const valueReady = method === 'none' || (method === 'totp' ? /^\d{6}$/.test(value) : value.length > 0)
    if (!account || !valueReady || busy) return
    const targetId = account.id
    const lockKey = `archive:${targetId}`
    if (inFlightOps.has(lockKey)) return
    inFlightOps.add(lockKey)
    setBusy(true)
    setError('')
    let token: string | undefined
    try {
      if (method !== 'none') {
        try {
          const res = await api.auth.stepUp({ method, value, purpose: 'line_account.archive' })
          if (!res.success) throw new Error(res.error)
          token = res.data.token
        } catch (caught) {
          if (aliveRef.current && currentAccountIdRef.current === targetId) {
            setError(stepUpFailureMessage(caught))
            setSecret('')
          }
          return
        }
      }
      if (!aliveRef.current || currentAccountIdRef.current !== targetId) return
      const res = await api.lineAccounts.archive(targetId, reason.trim() || undefined, token)
      if (!aliveRef.current || currentAccountIdRef.current !== targetId) return
      if (!res.success) throw new Error(res.error)
      setReason('')
      setSecret('')
      onClose()
      await onDone()
    } catch (caught) {
      if (aliveRef.current && currentAccountIdRef.current === targetId) {
        setError(archiveFailureMessage(caught))
      }
    } finally {
      inFlightOps.delete(lockKey)
      if (aliveRef.current && currentAccountIdRef.current === targetId) setBusy(false)
    }
  }

  return (
    <Frame
      open={account !== null}
      node="WOfBN"
      width={520}
      top={240}
      title={`「${account?.name ?? ''}」をアーカイブしますか？`}
      busy={busy}
      onCancel={close}
      actions={<>
        <Button type="button" onClick={close} disabled={busy}>キャンセル</Button>
        <Button type="button" variant="danger" onClick={() => void run()} disabled={busy || !ready} busy={busy} busyLabel="処理中…">
          {method === 'none' ? 'アーカイブする' : '本人確認してアーカイブする'}
        </Button>
      </>}
    >
      <Notice tone="info" presentation="account-note" icon={null}>一覧から外します。送受信は止まり、友だちと履歴は残ります。</Notice>
      <Field label="アーカイブの理由（任意）" htmlFor={reasonId}>
        <SaveErrorField names={["reason"]}><TextField
          id={reasonId}
          maxLength={500}
          placeholder="例：使わなくなったため"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          disabled={busy}
        /></SaveErrorField>
      </Field>
      {method === 'totp' ? (
        <div className={styles.verify}>
          <p className={styles.sub} id={secretId}>本人確認（認証アプリの6桁）</p>
          <SaveErrorField names={["secret"]}><OtpInput value={secret} onChange={setSecret} onComplete={(entered) => void run(entered)} visualLabel="認証コード（6桁）" labelledBy={secretId} invalid={Boolean(error)} busy={busy} /></SaveErrorField>
        </div>
      ) : method === 'password' ? (
        <Field label="本人確認（パスワード）" htmlFor={secretId}>
          <SaveErrorField names={["secret"]}><TextField id={secretId} type="password" autoComplete="current-password" value={secret} onChange={(event) => setSecret(event.target.value)} disabled={busy} /></SaveErrorField>
        </Field>
      ) : (
        <Notice tone="info" presentation="account-note" icon={null}>本人確認の方法（二段階認証・パスワード）が登録されていません。そのままアーカイブします。</Notice>
      )}
      <ErrorLine message={error} />
    </Frame>
  )
}

/* ------------------------------------------------------------------ */
/* アーカイブから戻す。戻った直後は「止まっている」状態。 */

export function RestoreDialog({ account, inFlightOps: externalOps, onClose, onDone }: {
  account: LineAccount | null
  inFlightOps?: Set<string>
  onClose: () => void
  onDone: () => Promise<void> | void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const localOpsRef = useRef(new Set<string>())
  const inFlightOps = externalOps ?? localOpsRef.current
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])
  const currentAccountIdRef = useRef(account?.id ?? null)
  currentAccountIdRef.current = account?.id ?? null
  useEffect(() => { setBusy(false); setError(''); setStepUp(null) }, [account?.id])
  const close = () => {
    if (busy) return
    setError('')
    onClose()
  }
  const run = async (stepUpToken?: string) => {
    if (!account || busy) return
    const targetId = account.id
    const targetName = account.name
    const lockKey = `restore:${targetId}`
    if (inFlightOps.has(lockKey)) return
    inFlightOps.add(lockKey)
    setBusy(true)
    setError('')
    try {
      const res = await api.lineAccounts.restore(targetId, stepUpToken)
      if (!aliveRef.current || currentAccountIdRef.current !== targetId) return
      if (!res.success) throw new Error(res.error)
      onClose()
      await onDone()
    } catch (caught) {
      if (!aliveRef.current || currentAccountIdRef.current !== targetId) return
      if (!stepUpToken && isStepUpRequired(caught)) {
        setStepUp({ purpose: 'line_account.credentials', action: `「${targetName}」をアーカイブから戻す`, retry: run })
        return
      }
      setError(withPermissionFailure(caught, describeSaveFailure(caught), 'store'))
    } finally {
      inFlightOps.delete(lockKey)
      if (aliveRef.current && currentAccountIdRef.current === targetId) setBusy(false)
    }
  }
  return (
    <>
      <Frame
        open={account !== null}
        width={520}
        top={260}
        title={`「${account?.name ?? ''}」をアーカイブから戻しますか？`}
        busy={busy}
        onCancel={close}
        actions={<>
          <Button type="button" onClick={close} disabled={busy}>キャンセル</Button>
          <Button type="button" variant="primary" onClick={() => void run()} disabled={busy} busy={busy} busyLabel="処理中…">アーカイブから戻す</Button>
        </>}
      >
        <Notice tone="info" presentation="account-note" icon={null}>一覧へ戻します。戻った直後は「止まっている」状態です。送受信を始めるには、接続を確かめてから「送受信を再開する」を使います。</Notice>
        <ErrorLine message={error} />
      </Frame>
      {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)} onClose={() => setStepUp(null)} />}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* 資格情報を差し替える。空の欄は送らない（今の値を消さない）。 */

export type CredentialKind = 'messaging' | 'login'

export function CredentialsDialog({ account, kind, inFlightSaves: externalSaves, onClose, onSaved }: {
  account: LineAccount | null
  kind: CredentialKind
  inFlightSaves?: Set<string>
  onClose: () => void
  onSaved: () => void
}) {
  const localSavesRef = useRef(new Set<string>())
  const inFlightSaves = externalSaves ?? localSavesRef.current
  /*
   * 対象のアカウント・種類ごとに中身を作り直す。A で入れかけた値を B へ持ち越して保存しない。
   * 登録の編集（EditDialog）と同じ形。
   */
  if (!account) return null
  return <CredentialsDialogBody key={`${account.id}:${kind}`} account={account} kind={kind} inFlightSaves={inFlightSaves} onClose={onClose} onSaved={onSaved} />
}

function CredentialsDialogBody({ account, kind, inFlightSaves, onClose, onSaved }: {
  account: LineAccount
  kind: CredentialKind
  inFlightSaves: Set<string>
  onClose: () => void
  onSaved: () => void
}) {
  const saveErrors = useSaveFormErrors()
  // 保存中に対象が切り替わってアンマウントされた場合、古い応答で新しい対象の窓を閉じたり再読込したりしない。
  // 付くたびに true へ戻す。開発時の StrictMode は付ける→外す→付けるを1回ずつ多く回すので、
  // 外すときだけ false にすると、付いているのに false が残って保存の結果と「保存中」の解除を捨てる。
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const secretId = useId()
  const secretField = kind === 'messaging' ? 'channelSecret' : 'loginChannelSecret'
  const depth = useContext(OverlayDepthContext)
  useInvalidFocus(fieldErrors, { secret: secretId })

  const close = () => {
    if (busy) return
    setSecret('')
    setError('')
    onClose()
  }
  const dirty = secret !== ''
  const guard = useUnsavedGuard({ dirty: dirty || busy, busy, onDiscard: close })
  const requestClose = () => guard.guarded(() => { if (!dirty) close() }, 'close')

  const save = async (stepUpToken?: string) => {
    const lockKey = `${account.id}:${kind}`
    if (busy || inFlightSaves.has(lockKey)) return
    const value = secret.trim()
    if (!value) {
      setFieldErrors({ secret: '差し替える値を入れてください。空の欄は今の値のままにします。' })
      setError('')
      return
    }
    inFlightSaves.add(lockKey)
    setBusy(true)
    setError('')
    try {
      const res = await api.lineAccounts.update(account.id, { [secretField]: value }, stepUpToken)
      if (!alive.current) return
      if (!res.success) throw new Error(res.error)
      setSecret('')
      onSaved()
      onClose()
    } catch (caught) {
      if (!alive.current) return
      const fieldFailure = saveErrors.capture(caught)
      // 接続情報の書き換えは大事な操作。本人確認を求められたら窓を立てる（V-1）。
      if (!stepUpToken && isStepUpRequired(caught)) {
        setStepUp({ purpose: 'line_account.credentials', action: '接続情報を変更する', retry: save })
        return
      }
      { if (!fieldFailure)
      setError('保存に失敗しました。通信を確かめて、もう一度お試しください。') }
    } finally {
      inFlightSaves.delete(lockKey)
      if (alive.current) setBusy(false)
    }
  }

  return (
    <SaveErrorScope errors={saveErrors}><>
      <Frame
        open
        node="Msb1j"
        width={560}
        top={200}
        title="資格情報を差し替える"
        busy={busy}
        leaveGuarded
        onCancel={requestClose}
        actions={<>
          <Button type="button" onClick={requestClose} disabled={busy}>キャンセル</Button>
          <Button type="button" variant="primary" onClick={() => void save()} disabled={busy} busy={busy} busyLabel="保存中…">
            <ShieldCheck size={16} aria-hidden="true" />本人確認して保存
          </Button>
        </>}
      >
        <p className={styles.sub}>{kind === 'messaging' ? 'Messaging API' : 'LINE Login'}</p>
        <Field label={kind === 'messaging' ? 'Channel Secret' : 'Login Channel Secret'} htmlFor={secretId} error={fieldErrors.secret} optional={kind !== 'messaging'}>
          <SaveErrorField names={[secretField]}><TextField id={secretId} type="password" autoComplete="off" aria-required={kind === 'messaging' || undefined} placeholder="••••••••••••（新しい値を貼る）" value={secret} onChange={(event) => { setSecret(event.target.value); setFieldErrors({}) }} disabled={busy} /></SaveErrorField>
        </Field>
        <Notice tone="info" presentation="account-note" icon={null}>
          {kind === 'messaging' ? '本人確認のあと、musuboがトークンを発行して接続を確かめます。' : '保存のときに本人確認が出ます。差し替えたあと、接続を確かめます。'}
        </Notice>
        <ErrorLine message={error} />
      </Frame>
      {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)} onClose={() => setStepUp(null)} />}
      <OverlayDepthContext.Provider value={depth + 1}><UnsavedLeaveDialog action={guard.leaveTarget?.kind === 'action' ? guard.leaveTarget.intent : undefined} open={guard.leaveTarget !== null} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} busy={busy} /></OverlayDepthContext.Provider>
    </></SaveErrorScope>
  )
}

/* ------------------------------------------------------------------ */
/* 登録の内容を編集する。変えた欄だけ送る。 */

export function EditDialog({ account, canEditTimezone, inFlightSaves: externalSaves, onClose, onSaved }: {
  account: AccountDetailView | null
  /** タイムゾーンはオーナーだけが変えられる。 */
  canEditTimezone: boolean
  inFlightSaves?: Set<string>
  onClose: () => void
  onSaved: () => void
}) {
  const localSavesRef = useRef(new Set<string>())
  const inFlightSaves = externalSaves ?? localSavesRef.current
  if (!account) return null
  return <EditDialogBody key={account.id} account={account} canEditTimezone={canEditTimezone} inFlightSaves={inFlightSaves} onClose={onClose} onSaved={onSaved} />
}

function EditDialogBody({ account, canEditTimezone, inFlightSaves, onClose, onSaved }: {
  account: AccountDetailView
  canEditTimezone: boolean
  inFlightSaves: Set<string>
  onClose: () => void
  onSaved: () => void
}) {
  const saveErrors = useSaveFormErrors()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const initialTimezone = account.timezone ?? 'Asia/Tokyo'
  const [name, setName] = useState(account.name)
  const [timezone, setTimezone] = useState(initialTimezone)
  const [loginChannelId, setLoginChannelId] = useState(account.loginChannelId ?? '')
  const [liffId, setLiffId] = useState(account.liffId ?? '')
  const [ogSiteName, setOgSiteName] = useState(account.ogSiteName ?? '')
  const [ogDescription, setOgDescription] = useState(account.ogDefaultDescription ?? '')
  const [ogImageUrl, setOgImageUrl] = useState(account.ogDefaultImageUrl ?? '')
  const [showOgMore, setShowOgMore] = useState(false)
  const [capacity, setCapacity] = useState(account.friendCapacity == null ? '' : formatNumber(account.friendCapacity))
  const [warnAt, setWarnAt] = useState(account.capacityWarnAt == null ? '' : formatNumber(account.capacityWarnAt))
  const [iconUrl, setIconUrl] = useState(account.iconUrl ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const ids = { name: useId(), tz: useId(), login: useId(), liff: useId(), og: useId(), ogDesc: useId(), cap: useId(), warn: useId() }
  const depth = useContext(OverlayDepthContext)
  const dirty = name !== account.name || timezone !== initialTimezone || loginChannelId !== (account.loginChannelId ?? '') || liffId !== (account.liffId ?? '') || ogSiteName !== (account.ogSiteName ?? '') || ogDescription !== (account.ogDefaultDescription ?? '') || ogImageUrl !== (account.ogDefaultImageUrl ?? '') || capacity !== (account.friendCapacity == null ? '' : formatNumber(account.friendCapacity)) || warnAt !== (account.capacityWarnAt == null ? '' : formatNumber(account.capacityWarnAt)) || iconUrl !== (account.iconUrl ?? '')
  const guard = useUnsavedGuard({ dirty: dirty || busy, busy, onDiscard: onClose })


  const close = () => {
    guard.guarded(() => { if (!dirty) onClose() }, 'close')
  }

  /* 保存で落ちた欄は、その欄の真下に理由を出して移る。 */
  const fields = useFormErrors()
  fields.define('name', 'アカウント名', () => (name.trim() ? null : 'アカウント名を入れてください。'), { required: true })
  fields.define('cap', '友だちの上限', () => (Number.isNaN(parseCount(capacity)) ? '数字で入れてください。' : null), { required: false })
  fields.define('warn', '警告を出す人数', () => {
    const capacityNext = parseCount(capacity)
    const warnNext = parseCount(warnAt)
    if (Number.isNaN(warnNext)) return '数字で入れてください。'
    return capacityNext !== null && !Number.isNaN(capacityNext) && warnNext !== null && warnNext > capacityNext ? '警告を出す人数は上限以下にしてください。上限を超える値は鳴りません。' : null
  }, { required: false })
  const fieldProps = (key: string) => ({ ...fields.bind(key), invalid: fields.invalid(key) })

  const save = async (stepUpToken?: string) => {
    if (busy || inFlightSaves.has(account.id)) return
    if (fields.submit().length > 0) {
      setError('')
      return
    }
    const capacityNext = parseCount(capacity)
    const warnNext = parseCount(warnAt)
    const payload: Parameters<typeof api.lineAccounts.update>[1] = {}
    if (name.trim() !== account.name) payload.name = name.trim()
    if (canEditTimezone && timezone.trim() !== initialTimezone) payload.timezone = timezone.trim()
    const loginNext = loginChannelId.trim() || null
    if (loginNext !== (account.loginChannelId ?? null)) {
      payload.loginChannelId = loginNext
      // Login の ID を空にするときは、組になる秘密も一緒にクリアする（片方だけ残すとサーバが拒否するため）。
      if (loginNext === null && account.loginChannelId) payload.loginChannelSecret = null
    }
    if ((liffId.trim() || null) !== (account.liffId ?? null)) payload.liffId = liffId.trim() || null
    if ((ogSiteName.trim() || null) !== (account.ogSiteName ?? null)) payload.ogSiteName = ogSiteName.trim() || null
    if ((ogDescription.trim() || null) !== (account.ogDefaultDescription ?? null)) payload.ogDefaultDescription = ogDescription.trim() || null
    if ((ogImageUrl.trim() || null) !== (account.ogDefaultImageUrl ?? null)) payload.ogDefaultImageUrl = ogImageUrl.trim() || null
    if (capacityNext !== (account.friendCapacity ?? null)) payload.friendCapacity = capacityNext
    if (warnNext !== (account.capacityWarnAt ?? null)) payload.capacityWarnAt = warnNext
    if ((iconUrl.trim() || null) !== (account.iconUrl ?? null)) payload.iconUrl = iconUrl.trim() || null
    if (Object.keys(payload).length === 0) {
      onClose()
      return
    }
    inFlightSaves.add(account.id)
    setBusy(true)
    setError('')
    try {
      const res = await api.lineAccounts.update(account.id, payload, stepUpToken)
      if (!alive.current) return
      if (!res.success) throw new Error(res.error)
      onSaved()
      onClose()
    } catch (caught) {
      if (!alive.current) return
      const fieldFailure = saveErrors.capture(caught);

      if (!stepUpToken && isStepUpRequired(caught)) {
        setStepUp({ purpose: 'line_account.credentials', action: '接続情報を変更する', retry: save });

        return
      }
      { if (!fieldFailure)
      setError('保存に失敗しました。通信を確かめて、もう一度お試しください。') }
    } finally {
      inFlightSaves.delete(account.id)
      if (alive.current) setBusy(false)
    }
  }

  return (
    <SaveErrorScope errors={saveErrors}><>
      <Frame
        open
        node="n9Z2P"
        width={960}
        top={120}
        title="登録の内容を編集する"
        busy={busy}
        leaveGuarded
        onCancel={close}
        actions={<>
          <Button type="button" onClick={close} disabled={busy}>キャンセル</Button>
          <Button type="button" variant="primary" onClick={() => void save()} disabled={busy} busy={busy} busyLabel="保存中…">
            <Check size={16} aria-hidden="true" />保存する
          </Button>
        </>}
      ><DialogColumns summary={<DialogFormRow>
        <div className={styles.pair}>
          <Field label="アカウント名" htmlFor={ids.name} error={fields.error('name')} requirement={fields.requirement('name')}>
            <SaveErrorField names={["name"]}><TextField {...fieldProps('name')} id={ids.name} required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} disabled={busy} /></SaveErrorField>
          </Field>
          {canEditTimezone ? (
            <div className={styles.narrow}>
              <Field label="タイムゾーン" htmlFor={ids.tz}>
                <SaveErrorField names={["timezone"]}><TextField id={ids.tz} value={timezone} onChange={(event) => setTimezone(event.target.value)} disabled={busy} /></SaveErrorField>
              </Field>
            </div>
          ) : null}
        </div>
        <div className={styles.pair}>
          <Field label="LINE Login（任意）" htmlFor={ids.login}>
            <SaveErrorField names={["loginChannelId", "login_channel_id"]}><TextField id={ids.login} placeholder="チャネル ID" value={loginChannelId} onChange={(event) => setLoginChannelId(event.target.value)} disabled={busy} /></SaveErrorField>
          </Field>
          <Field label="LIFF（任意）" htmlFor={ids.liff}>
            <SaveErrorField names={["liffId", "liff_id"]}><TextField id={ids.liff} placeholder="LIFF ID" value={liffId} onChange={(event) => setLiffId(event.target.value)} disabled={busy} /></SaveErrorField>
          </Field>
        </div>
        <div className={styles.pair}>
          <Field label="友だちの上限" htmlFor={ids.cap} error={fields.error('cap')} requirement={fields.requirement('cap')}>
            <SaveErrorField names={["capacity"]}><NumberInput numericText {...fieldProps('cap')} id={ids.cap} inputMode="numeric" placeholder="管理しない" value={capacity} onChange={(event) => setCapacity(event.target.value)} disabled={busy} /></SaveErrorField>
          </Field>
          <Field label="警告を出す人数" htmlFor={ids.warn} error={fields.error('warn')} requirement={fields.requirement('warn')}>
            <SaveErrorField names={["warnAt", "warn_at"]}><NumberInput numericText {...fieldProps('warn')} id={ids.warn} inputMode="numeric" placeholder="警告しない" value={warnAt} onChange={(event) => setWarnAt(event.target.value)} disabled={busy} /></SaveErrorField>
          </Field>
        </div>
      </DialogFormRow>}>
          <DialogFormRow>
            <div className={styles.field}>
              <div className={styles.labelRow}>

                <Button type="button" variant="text" presentation="account-inline" aria-expanded={showOgMore} onClick={() => setShowOgMore((value) => !value)}>
                  {showOgMore ? '説明と画像を閉じる' : '説明と画像も変更する'}
                </Button>
              </div>
              <SaveErrorField names={["ogSiteName", "og_site_name"]}><Field label="ブランド設定（OGP）" htmlFor={ids.og}><TextField id={ids.og} placeholder="共有したときに出る名前" value={ogSiteName} onChange={(event) => setOgSiteName(event.target.value)} disabled={busy} /></Field></SaveErrorField>
            </div>
            {showOgMore ? (
              <>
                <Field label="共有したときの説明" htmlFor={ids.ogDesc}>
                  <SaveErrorField names={["ogDescription", "og_description"]}><TextField id={ids.ogDesc} value={ogDescription} onChange={(event) => setOgDescription(event.target.value)} disabled={busy} /></SaveErrorField>
                </Field>
                <SaveErrorField names={["ogImageUrl"]}><ImageUploader
                  mode="url"
                  size="compact"
                  label="共有したときの画像"
                  title="共有したときの画像を追加"
                  disabled={busy}
                  value={ogImageUrl ? { mode: 'url', url: ogImageUrl } : null}
                  onChange={(next) => setOgImageUrl(next?.mode === 'url' ? next.url : '')}
                /></SaveErrorField>
              </>
            ) : null}
            <SaveErrorField names={["iconUrl"]}><ImageUploader
              mode="url"
              size="compact"
              label="アイコン"
              title="アイコンを追加"
              disabled={busy}
              value={iconUrl ? { mode: 'url', url: iconUrl } : null}
              onChange={(next) => setIconUrl(next?.mode === 'url' ? next.url : '')}
            /></SaveErrorField>
          </DialogFormRow>
        </DialogColumns>
        <ErrorLine message={error} />
      </Frame>
      {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)} onClose={() => setStepUp(null)} />}
      <OverlayDepthContext.Provider value={depth + 1}><UnsavedLeaveDialog action={guard.leaveTarget?.kind === 'action' ? guard.leaveTarget.intent : undefined} open={guard.leaveTarget !== null} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} busy={busy} /></OverlayDepthContext.Provider>
    </></SaveErrorScope>
  )
}

/* ------------------------------------------------------------------ */
/* テスト送信先を変える。中身は今の部品（検索・追加・外す）をそのまま使う。 */

export function TestRecipientsDialog({ accountId, open, onClose }: { accountId: string; open: boolean; onClose: () => void }) {
  return (
    <Frame
      open={open}
      width={560}
      top={160}
      title="テスト送信先"
      onCancel={onClose}
    >
      <Notice tone="info" presentation="account-note" icon={null}>リマインダや配信のテスト送信が届く先です。変更はこのアカウントだけに効きます。</Notice>
      <div className={styles.fill}><TestRecipientsSetting accountId={accountId} /></div>
    </Frame>
  )
}
