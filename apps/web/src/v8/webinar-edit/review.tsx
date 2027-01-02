'use client'
import Card from '@/components/shared/card'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, Play, Send } from 'lucide-react'
import { CreatePage } from '@/components/templates'
import Button from '@/components/shared/button'
import { useInAppNavigate } from '@/components/shared/list-navigation'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { useTestRecipients } from './use-test-recipients'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import Notice from '@/components/shared/notice'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import StopNotice, { CHECK_FAILED, useStop } from '@/components/shared/stop-notice'
import { webinarStopOf } from './publish-stop'
import { publicationStateLabel } from '@/components/webinars/publication-label'
import { webinarErrorText } from '@/components/webinars/webinar-error-text'
import { webinarApi, type WebinarPublishValidation } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import type { EditContext, WizardChrome } from './types'
import form from './form.module.css'
import styles from './review.module.css'
import { emptyValue } from '@/components/shared/empty-value'
import { summaryRows, reviewActionSummaryText, reviewMonitoringText } from './review-summary'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'


/*
 * ★V8 ウェビナーの ⑤確認（Pencil ）。
 * 設定のまとめ。右は公開ページでの見え方。下の帯の主ボタンは「この版を公開」。
 * 公開前の検査の一覧は出さない（C05）。足りない物があるときは、押したときに赤字で理由を出す。
 * 口・公開の決まりは BEHAVIOR.md。
 */


const FLAGS = ['registrationEnabled', 'dayBeforeEnabled', 'hourBeforeEnabled', 'startEnabled', 'missedEnabled', 'completedEnabled'] as const

export default function ReviewPane({ ctx, chromeFor, inFlightOps }: { ctx: EditContext; chromeFor: (primary: ReactNode) => WizardChrome; inFlightOps?: Set<string> }) {
  const saveErrors = useSaveFormErrors()
  const { webinar, editor, readOnly } = ctx
  const localOpsRef = useRef(new Set<string>())
  const opsSet = inFlightOps ?? localOpsRef.current
  const navigate = useInAppNavigate()
  const aliveRef = useRef(true)
  const webinarIdRef = useRef(webinar.id)
  webinarIdRef.current = webinar.id
  const [validation, setValidation] = useState<WebinarPublishValidation | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [publishing, setPublishing] = useState(false)
  const [publishError, setPublishError] = useState('')
  /** ［この版を公開］を押して止めた理由。 */
  const { shown: stopped, show: showStop, clear: clearStop } = useStop(`${webinar.id}:${state}:${editor.version}`)
  const [testing, setTesting] = useState<false | 'page' | 'notify'>(false)
  const [notice, setNotice] = useState('')
  const [notifyConfirm, setNotifyConfirm] = useState(false)
  const testRecipients = useTestRecipients(webinar.id, notifyConfirm)
  const [notifyCount, setNotifyCount] = useState<{ on: number; missedOff: boolean } | null>(null)
  const [notifyState, setNotifyState] = useState<'loading' | 'ready' | 'unset' | 'error'>('loading')
  const [notifyAttempt, setNotifyAttempt] = useState(0)
  const requestId = useRef(0)
  const lock = useRef(false)
  const version = useRef(editor.version)
  useEffect(() => { version.current = editor.version }, [editor.version])
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false; lock.current = false }
  }, [])

  const load = useCallback(() => {
    const id = ++requestId.current
    setState('loading')
    setValidation(null)
    void webinarApi.publishValidation(webinar.id).then((response) => {
      if (!Array.isArray(response.data.checks)) throw new Error('invalid_validation')
      if (id !== requestId.current) return
      setValidation(response.data)
      setState('ready')
    }).catch(() => { if (id === requestId.current) setState('error') })
  }, [webinar.id])
  useEffect(() => {
    load()
    return () => { requestId.current += 1 }
  }, [load, editor.version])
  useEffect(() => {
    let active = true
    setNotifyCount(null)
    setNotifyState('loading')
    void webinarApi.notifications(webinar.id).then((response) => {
      const settings = response.data.settings
      // 読めた上で null は「まだ決めていない」。読めなかった時（失敗・形が違う）とは分ける。
      if (settings === null) { if (active) setNotifyState('unset'); return }
      if (!settings) throw new Error('notifications_unavailable')
      if (active) { setNotifyCount({ on: FLAGS.filter((flag) => settings[flag]).length, missedOff: !settings.missedEnabled }); setNotifyState('ready') }
    }).catch(() => { if (active) { setNotifyCount(null); setNotifyState('error') } })
    return () => { active = false }
  }, [webinar.id, notifyAttempt])

  const lockReason = usePermissionLockReason(!readOnly)
  const canPublish = !readOnly && !lockReason && !publishing && testing === false

  const testNotify = async () => {
    const targetId = webinar.id
    const testKey = `${targetId}:review-test`
    if (lock.current || opsSet.has(testKey) || !notifyConfirm || !testRecipients.isCurrent() || !testRecipients.preview) return
    lock.current = true
    opsSet.add(testKey)
    setTesting('notify')
    setNotice('')
    try {
      const res = await webinarApi.testNotifications(targetId, testRecipients.preview!.token, testRecipients.preview!.confirmationId)
      if (!aliveRef.current || webinarIdRef.current !== targetId) return false
      setNotifyConfirm(false)
      setNotice(`通知をテスト送信しました。成功 ${formatNumber(res.data.sent)} 件・失敗 ${formatNumber(res.data.failed)} 件`)
      // Delivery was acknowledged. A failed refresh must never resend it.
      void webinarApi.editor(targetId).then(refreshed => { if (aliveRef.current && webinarIdRef.current === targetId) ctx.onEditorChange(refreshed.data) }).catch(cause => { if (aliveRef.current && webinarIdRef.current === targetId) setNotice(webinarErrorText(cause, '表示を読み直してください。')) })
      return true
    } catch (cause) {
      if (!aliveRef.current || webinarIdRef.current !== targetId) return false
      const fieldFailure = saveErrors.capture(cause)

      { if (!fieldFailure)
      setNotice(webinarErrorText(cause, 'テスト送信できませんでした。時間をおいてもう一度お試しください。')) }
      return false
    } finally {
      opsSet.delete(testKey)
      lock.current = false
      if (aliveRef.current) setTesting(false)
    }
  }
  const publish = async () => {
    const targetId = webinar.id
    const publishKey = `${targetId}:publish`
    if (!canPublish || lock.current || opsSet.has(publishKey)) return
    lock.current = true
    opsSet.add(publishKey)
    setPublishing(true)
    setPublishError('')
    clearStop()
    try {
      // 保存していない段があれば、先に保存する。古い内容を公開しない。
      if (!await ctx.saveUnsaved()) return
      if (!aliveRef.current || webinarIdRef.current !== targetId) return
      const checked = await webinarApi.publishValidation(targetId).catch(() => null)
      if (!aliveRef.current || webinarIdRef.current !== targetId) return
      if (!checked || !Array.isArray(checked.data?.checks)) { showStop(CHECK_FAILED); return }
      if (checked.data.version !== version.current) { setPublishError('ほかの画面で内容が変わりました。画面を読み直してから、もう一度押してください。'); return }
      const stop = webinarStopOf(checked.data.checks.filter((check) => check.status === 'failed'), (step) => { clearStop(); ctx.goStep(step) })
      if (stop) { showStop(stop); return }
      await webinarApi.publish(targetId, checked.data.version)
      if (!aliveRef.current || webinarIdRef.current !== targetId) return
      ctx.onPublished()
      navigate(`/webinars/published?id=${encodeURIComponent(targetId)}`)
    } catch (cause) {
      if (aliveRef.current && webinarIdRef.current === targetId) {
        const fieldFailure = saveErrors.capture(cause)

        { if (!fieldFailure)
        showStop({ message: webinarErrorText(cause, 'しばらくおいてから、もう一度押してください。') }) }
      }
    } finally {
      opsSet.delete(publishKey)
      lock.current = false
      if (aliveRef.current) setPublishing(false)
    }
  }

  const summary: Array<[string, string]> = [
    ['開催形式', editor.deliveryKind === 'scheduled' ? '日時指定・開催回あり' : editor.deliveryKind === 'external' ? '外部の動画' : 'オンデマンド・いつでも視聴'],
    ['動画', `${webinar.videoPrefix || webinar.videoMediaId ? '動画あり' : '未設定'}・配信枠 ${formatNumber(webinar.schedule?.length ?? 0)}件`],
    ['公開期間', publicationStateLabel(webinar.publicationState, webinar.publicationStartsAt, webinar.publicationEndsAt) ?? '—（公開期間は未設定）'],
    ['案内ボタン', ctx.ctaCount > 0 ? `${formatNumber(ctx.ctaCount)}件` : emptyValue('unconfigured')],
    ['申込フォーム', editor.publicPage?.form?.name ?? emptyValue('unconfigured')],
    ['通知', notifyCount === null ? (notifyState === 'error' ? '通知設定を確認できません' : notifyState === 'unset' ? '未設定' : '読み込み中…') : `${notifyCount.on} つ${notifyCount.missedOff ? '（見逃し案内は止めている）' : ''}`],
    ['視聴後の動き', reviewActionSummaryText(validation)],
  ]
  const chrome = chromeFor(readOnly ? null : (
    <Button variant="primary" disabled={!canPublish} busy={publishing} busyLabel="公開しています…" onClick={() => void publish()}><Check size={16} aria-hidden="true" />この版を公開</Button>
  ))

  return (
    <SaveErrorScope errors={saveErrors}><CreatePage
      boardId="XCUNf"
      title={chrome.title}
      actions={chrome.actions}
      identity={chrome.identity}
      steps={chrome.steps}
      help={`${summaryRows(webinar, ctx.analytics).map(row => `${row.label}：${row.value}${row.note ? `（${row.note}）` : ''}`).join('・')}。すべての段がそろうと公開できます。公開すると、申込ページと LINE の案内が使えるようになります。${editor.monitoring ? ` 監視：${reviewMonitoringText(editor.monitoring.notificationFailures + editor.monitoring.viewSegmentFailures + editor.monitoring.actionFailures)}` : ''}`}
      footerActions={chrome.footerActions}
      status={chrome.status}
      preview={<>
        <h2 className={form.previewTitle}>公開ページでの見え方</h2>
        <div className={styles.pageCard}>
          <p className={styles.pageTitle} title={webinar.title}>{webinar.title}</p>
          <span className={styles.player} aria-hidden="true"><Play size={40} /></span>
        </div>
        <div className={form.previewActions}>
          {ctx.canOpenPublicPage && ctx.publicUrl ? <Button external href={ctx.publicUrl}  >公開ページを見る</Button> : null}
          {<PermissionGatedButton allowed={!readOnly} disabled={testing !== false || publishing} onClick={() => { setNotice(''); setNotifyConfirm(true) }}><Send size={16} aria-hidden="true" />テストを送る</PermissionGatedButton>}
        </div>
        {!ctx.canOpenPublicPage && ctx.publicPageReason ? <p className={form.previewNote}>{ctx.publicPageReason}</p> : null}
        {ctx.analytics ? <p className={form.previewNote}>{`申込 ${formatNumber(ctx.analytics.summary.reservations)} 人`}</p> : null}
      </>}
    >
      {stopped && !readOnly ? <StopNotice key={stopped.id} action="公開" stop={stopped.stop} /> : null}
      <Card variant="form" gap="normal" aria-labelledby="webinar-summary-title" data-wc-pane="review">
        <div className={form.cardHead}><h2 id="webinar-summary-title" className={form.cardTitle}>設定のまとめ</h2></div>
        <dl className={styles.summary}>
          {summary.map(([label, value]) => (
            <div key={label} className={styles.summaryRow}>
              <dt className={styles.summaryLabel}>{label}</dt>
              <dd className={`${styles.summaryValue} ${label === '通知' && notifyState === 'error' ? '' : form.ellipsis}`} title={value}>{value}{label === '通知' && notifyState === 'error' ? <>{' '}<Button type="button" variant="text" size="inline" onClick={() => setNotifyAttempt(attempt => attempt + 1)}>通知設定を読み直す</Button></>
                : label === '通知' && notifyState === 'unset' ? <>{' '}<Button type="button" variant="text" size="inline" onClick={() => ctx.goStep('notifications')}>通知の設定を開く</Button></> : null}</dd>
            </div>
          ))}
        </dl>
        {state === 'error' ? <Notice tone="info" action={<Button onClick={load}>もう一度読み込む</Button>}>視聴後の動きを読み込めませんでした。</Notice> : null}
        {notice ? <p className={form.cardNote} role="status">{notice}</p> : null}
        {publishError ? <Notice tone="danger" className={form.fieldErrorNoticePlacement} >{publishError}</Notice> : null}
      </Card>

      <ConfirmDialog open={notifyConfirm} title="通知をテスト送信しますか？" description="アカウント設定で登録したテスト受信者へ、実際のLINEメッセージを送ります。申込者全員には届きません。" confirmLabel="テストを送る" confirmDisabled={!testRecipients.preview || testRecipients.preview.count === 0} busy={testing === 'notify'} onCancel={() => { if (testing === false) setNotifyConfirm(false) }} error={notice || undefined} onSuccess={() => setNotifyConfirm(false)} onConfirm={() => testNotify()}><OperationTargetSummary accounts={[{ id: webinar.accountId ?? '' }]} />
        <p className="text-body">{testRecipients.preview ? `テスト受信者 ${testRecipients.preview.count} 人：${testRecipients.preview.recipients.map(person => person.displayName || '名前未設定').join('、')}` : testRecipients.error ? 'テスト受信者を確認できません。設定を確かめて開き直してください。' : 'テスト受信者を確認しています。'}</p></ConfirmDialog>
    </CreatePage></SaveErrorScope>
  )
}
