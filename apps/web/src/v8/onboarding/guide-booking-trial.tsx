'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import Button from '@/components/shared/button'
import Chip from '@/components/shared/chip'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import TextLink from '@/components/shared/text-link'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { bookingTrialApi, type BookingTrialState } from '@/lib/booking-trial-api'
import { formatDate } from '@/lib/format'
import { qrToDataURL } from '@/lib/qr-image'
import shared from './guide-last-step.module.css'
import styles from './guide-booking-trial.module.css'

const TITLE = '予約の流れを試す'
const POLL_MS = 2500
const LEDGER_HREF = '/restaurant-test/reservations'
const CANCEL_REASON = 'はじめの設定のテスト予約'

type StepKey = keyof BookingTrialState['steps']
const STEPS: ReadonlyArray<{ key: StepKey; title: string; detail: string }> = [
  { key: 'friend', title: '友だち追加', detail: '自分のLINEで友だちになる' },
  { key: 'booking', title: '予約', detail: 'リッチメニューの［予約する］から1件入れる' },
  { key: 'notice', title: '完了メッセージ', detail: '予約の確定をLINEで送る' },
  { key: 'ledger', title: '予約台帳', detail: '台帳に予約が入る' },
]

/**
 * はじめにやること 9番目（飲食店）。店の人が自分の LINE で 友だち追加 → 予約 → 完了メッセージ → 予約台帳 を確かめる。
 * 4つは Worker が読んだ結果をそのまま出し、開いているあいだは数秒ごとに読み直す。
 */
export function GuideBookingTrial({ accountId, step, total, onDone, onLater }: {
  accountId: string
  step: number
  total: number
  onDone: () => void
  onLater: () => void
}) {
  const [data, setData] = useState<BookingTrialState | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [busy, setBusy] = useState<'cancel' | 'keep' | null>(null)
  const [actionError, setActionError] = useState('')
  const saveErrors = useSaveFormErrors()
  const mounted = useRef(false)
  const reading = useRef(false)
  const identityAsked = useRef(false)
  const done = useRef(onDone)
  useEffect(() => { done.current = onDone }, [onDone])

  const read = useCallback(async () => {
    if (reading.current) return
    reading.current = true
    try {
      const next = await bookingTrialApi.status(accountId)
      if (!mounted.current) return
      setData(next)
      setLoadFailed(false)
    } catch {
      if (mounted.current) setLoadFailed(true)
    } finally {
      reading.current = false
    }
  }, [accountId])

  useEffect(() => {
    mounted.current = true
    void read()
    return () => { mounted.current = false }
  }, [read])

  const completed = data?.completed === true
  useEffect(() => {
    if (completed || busy) return
    const tick = () => { if (!document.hidden) void read() }
    const timer = window.setInterval(tick, POLL_MS)
    window.addEventListener('focus', tick)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [busy, completed, read])

  /* まだ本人の LINE が分からないときは、確認用のリンクを1回だけ取る（QR はそれを指す）。 */
  const friend = data?.steps.friend === true
  useEffect(() => {
    if (!data || friend || identityAsked.current) return
    identityAsked.current = true
    void bookingTrialApi.identity(accountId).then(
      result => { if (mounted.current) setVerificationUrl(result.verificationUrl) },
      () => { /* 友だち追加のリンクで進める */ },
    )
  }, [accountId, data, friend])

  const openUrl = (friend ? null : verificationUrl) ?? data?.friendUrl ?? null
  useEffect(() => {
    if (!openUrl) { setQr(null); return }
    let active = true
    void qrToDataURL(openUrl, { width: 336, margin: 2 }).then(
      url => { if (active) setQr(url) },
      () => { if (active) setQr(null) },
    )
    return () => { active = false }
  }, [openUrl])

  const steps = data?.steps
  const count = steps ? STEPS.filter(item => steps[item.key]).length : 0
  const ready = count === STEPS.length && Boolean(data?.reservation)
  const reservation = data?.reservation ?? null

  const finish = async (outcome: 'cancel' | 'keep') => {
    if (busy || !ready || !reservation) return
    setBusy(outcome)
    setActionError('')
    try {
      const next = await bookingTrialApi.complete(accountId, outcome)
      if (!mounted.current) return
      setData(next)
      if (outcome === 'cancel') {
        try {
          await restaurantTestApi.updateReservation(accountId, reservation.id, { status: 'cancelled', cancellationReason: CANCEL_REASON })
        } catch (caught) {
          if (mounted.current && !saveErrors.capture(caught)) setActionError('完了にしましたが、テスト予約を取り消せませんでした。予約台帳から取り消してください。')
          return
        }
      }
      done.current()
    } catch (caught) {
      if (mounted.current && !saveErrors.capture(caught)) setActionError('完了にできませんでした。もう一度お試しください。')
    } finally {
      if (mounted.current) setBusy(null)
    }
  }

  const waitingReason = !steps ? undefined
    : !steps.friend ? '友だち追加が済むと押せます'
    : !steps.booking ? '予約が入ると押せます'
    : '完了メッセージを送ると押せます'

  return (
    <Dialog open size="large" title={TITLE} titleContent={<span className={shared.testTitle}>
      <span className={shared.step}>{step}/{total}</span>
      <strong>{TITLE}</strong>
    </span>} headerIcon={false} showCloseButton plainCloseButton busy={busy !== null} onCancel={onLater}
      {...(ready || completed ? {
        footer: <DialogActions>
          {completed ? <Button variant="primary" onClick={() => done.current()}>次へ</Button> : <>
            <Button onClick={() => void finish('keep')} disabled={busy !== null} busy={busy === 'keep'} busyLabel="完了しています…">予約を残して完了</Button>
            <Button variant="primary" onClick={() => void finish('cancel')} disabled={busy !== null} busy={busy === 'cancel'} busyLabel="取り消しています…">予約を取り消して完了</Button>
          </>}
        </DialogActions>,
      } : {
        cancelLabel: 'あとで', confirmLabel: '完了する', confirmDisabled: true, confirmDisabledReason: waitingReason, onConfirm: () => {},
      })}
    >
      <SaveErrorScope errors={saveErrors}>
      <div className={styles.body} data-guide-booking-trial="">
        {loadFailed ? <div className={styles.notice}><Notice tone="warn" appearance="subtle" statusWord={false}>進み具合を確認できませんでした。数秒後にもう一度確かめます。</Notice></div> : null}
        {actionError ? <div className={styles.notice}><Notice tone="danger" role="alert">{actionError}</Notice></div> : null}
        <div className={styles.qr}>
          <span className={styles.qrFrame}>{qr ? <img src={qr} alt="お店のLINEを開くQRコード" width={168} height={168} /> : null}</span>
          <span>スマホで読み取る</span>
        </div>
        <div className={styles.checks}>
          {openUrl ? <div className={styles.open}><Button fullWidth variant={friend ? 'secondary' : 'primary'} href={openUrl} external>LINEで開く</Button></div> : null}
          <span className={styles.count} role="status">{`${count} / ${STEPS.length} できた`}</span>
          <ol className={styles.list} aria-label="確かめること">
            {STEPS.map((item, index) => {
              const ok = steps?.[item.key] === true
              const stalled = item.key === 'notice' && !ok && data?.noticeStalled === true
              return (
                <li key={item.key} className={styles.row}>
                  <div className={styles.rowMain}>
                    <span className={styles.mark} data-done={ok} aria-hidden="true">{ok ? <Check size={14} strokeWidth={3} /> : index + 1}</span>
                    <span className={styles.text}><span className={styles.title}>{item.title}</span><span className={styles.detail}>{item.detail}</span></span>
                    <span className={styles.side}>
                      <Chip tone={ok ? 'ok' : stalled ? 'warn' : 'neutral'}>{ok ? 'できた' : stalled ? 'まだ送れていません' : '待っています'}</Chip>
                      {item.key === 'ledger' && ok ? <TextLink tone="action" href={LEDGER_HREF}>台帳で見る</TextLink> : null}
                    </span>
                  </div>
                  {stalled ? <div className={styles.rowAction}><Button size="compact" href={'/accounts/detail?' + new URLSearchParams({ id: accountId })} external>LINEの接続を確認する</Button></div> : null}
                </li>
              )
            })}
          </ol>
        </div>
        {ready && reservation ? <div className={styles.reservation}>
          <span className={styles.reservationLabel}>テスト予約</span>
          <span className={styles.reservationValue}>{`${formatDate(reservation.startsAt, { style: 'detail' })}・${reservation.guestCount}名`}</span>
        </div> : null}
      </div>
      </SaveErrorScope>
    </Dialog>
  )
}
