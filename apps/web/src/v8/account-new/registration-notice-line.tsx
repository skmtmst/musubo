'use client'

import { useEffect, useState } from 'react'
import { api, type HqLineRegistration } from '@/lib/api'
import { qrToDataURL } from '@/lib/qr-image'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import styles from './register.module.css'

const STATUS_INTERVAL_MS = 5000

export default function RegistrationNoticeLine() {
  const [open, setOpen] = useState(false)
  const [linked, setLinked] = useState(false)
  const [info, setInfo] = useState<HqLineRegistration | null>(null)
  const [qr, setQr] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    let active = true
    let busy = false
    const check = async () => {
      if (busy) return
      busy = true
      try {
        const response = await api.hqNotices.lineRegistrationStatus()
        if (active && response.success && response.data.linked) {
          setLinked(true)
          setOpen(false)
        }
      } catch { /* 押したあとに状態をもう一度確かめる。 */ }
      finally { busy = false }
    }
    void check()
    if (!open) return () => { active = false }
    const timer = setInterval(() => { setNow(Date.now()); void check() }, STATUS_INTERVAL_MS)
    return () => { active = false; clearInterval(timer) }
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    setInfo(null)
    setQr('')
    setFailed(false)
    setNow(Date.now())
    void api.hqNotices.lineRegistration().then(async response => {
      if (!active) return
      if (!response.success) { setFailed(true); return }
      if (response.data.available && response.data.linked) { setLinked(true); setOpen(false); return }
      setNow(Date.now())
      setInfo(response.data)
      if (response.data.available && response.data.addFriendUrl) {
        const image = await qrToDataURL(response.data.addFriendUrl, { width: 220, margin: 1 }).catch(() => '')
        if (active) setQr(image)
      }
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [open, attempt])

  const expiresAt = info?.available && info.codeExpiresAt ? Date.parse(info.codeExpiresAt) : NaN
  const minutesLeft = Number.isFinite(expiresAt) ? Math.ceil((expiresAt - now) / 60000) : null
  const expired = minutesLeft !== null && minutesLeft <= 0
  const remainingTime = minutesLeft === null ? null : minutesLeft >= 60
    ? `あと${Math.floor(minutesLeft / 60)}時間${minutesLeft % 60 ? `${minutesLeft % 60}分` : ''}使えます`
    : `あと${minutesLeft}分使えます`
  return <Card as="section" layout="vertical" surface="standard" contentPadding="var(--tpl-htn-note-pad)" gap="var(--tpl-htn-gap-s)">
    <div className={styles.connectionSummary}>
      <h3 className={styles.connectionSummaryValue}>musuboからの大事なお知らせをLINEで受け取る</h3>
      <StatusBadge tone={linked ? 'success' : 'neutral'} role="status" dot={false}>{linked ? '連携済み' : '任意'}</StatusBadge>
      {!linked ? <Button type="button" aria-expanded={open} aria-controls="registration-notice-line"
        onClick={() => setOpen(value => !value)}>{open ? '閉じる' : '連携する'}</Button> : null}
    </div>
    {open && !linked ? <div id="registration-notice-line" className={styles.connectionStack}>
      {failed ? <Notice tone="danger" role="alert" message="案内を読み込めませんでした。"
        action={<Button type="button" onClick={() => setAttempt(value => value + 1)}>もう一度読み込む</Button>} />
        : !info ? <p className="text-body" role="status">案内を読み込んでいます…</p>
          : !info.available ? <p className="text-body">通知専用LINEはまだ運営側で設定されていません。設定できしだい、この画面からご案内します。</p>
            : <div className={styles.qrBlock}>
              {qr ? <div className={styles.qrFrame}>
                {/* eslint-disable-next-line @next/next/no-img-element -- その場で生成したQR画像。 */}
                <img src={qr} alt="通知専用LINEの友だち追加QRコード" width={220} height={220} />
              </div> : null}
              <div className={styles.qrSide}>
                <ol>
                  <li>スマホのLINEでQRを読み取り、友だち追加する</li>
                  <li>トークに、下の6桁のコードを送る</li>
                </ol>
                {!qr && info.addFriendUrl ? <Button external href={info.addFriendUrl}>通知専用LINEを開く</Button> : null}
                {expired ? <div role="status">期限が切れました <Button type="button" onClick={() => setAttempt(value => value + 1)}>新しいコードを出す</Button></div>
                  : info.code ? <p className="text-body"><strong aria-label={`確認コード ${info.code}`}>{info.code}</strong> {remainingTime}</p> : null}
              </div>
            </div>}
    </div> : null}
  </Card>
}
