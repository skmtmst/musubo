'use client'
import { useEffect, useRef, useState } from 'react'
import { Download, Eye, FileText, Image as ImageIcon } from 'lucide-react'
import type { AccountEmailAttachment } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Dialog from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import TruncatedText from '@/components/shared/truncated-text'
import { ApiError, api } from '@/lib/api'
import { formatSize } from './attachments'
import styles from './store-email-files.module.css'

const REASON: Record<string, string> = {
  FILE_GONE: 'お店のメールに、このメールが見つかりません。お店のメールで消したか、別の場所に移した可能性があります。',
  LOGIN_FAILED: 'お店のメールに入れませんでした。オーナーか管理者がつなぎ直すと見られます。',
  FILE_UNSAFE: '安全を確かめられないファイルのため、ここでは開けません。お店のメールで見てください。',
}
const failureOf = (error: unknown) => {
  const code = error instanceof ApiError ? error.code ?? '' : ''
  return { code, text: REASON[code] ?? 'お店のメールから取り寄せられませんでした。時間をおいて、もう一度お試しください。' }
}
type Failure = ReturnType<typeof failureOf>
const HINT = { view: '見る', save: '保存', shop_mail: 'お店のメールで見てください' } as const

/** 店のメールの添付。中身は musubo に残さず、押した時にお店のメールから取り寄せる。 */
export default function StoreEmailFiles({ accountId, files, disabled, lockedReason, canConnect, onSave }: {
  accountId: string; files: AccountEmailAttachment[]; disabled: boolean; lockedReason?: string; /** 「連携」でつなぎ直せる人か。 */ canConnect: boolean
  onSave: (id: string, filename: string) => Promise<void>
}) {
  const [open, setOpen] = useState<AccountEmailAttachment | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [failed, setFailed] = useState<({ id: string } & Failure) | null>(null)
  const save = async (file: AccountEmailAttachment) => {
    setSaving(file.id)
    setFailed(null)
    try { await onSave(file.id, file.filename) } catch (error) { setFailed({ id: file.id, ...failureOf(error) }) } finally { setSaving(null) }
  }
  return <div className={styles.files}>
    {files.map((file) => {
      const Kind = file.contentType.startsWith('image/') ? ImageIcon : FileText
      const inner = <>
        <Kind aria-hidden className={styles.icon} />
        <span className={styles.text}>
          <span className={styles.name}><TruncatedText value={file.filename} /></span>
          <span className={styles.sub}>{formatSize(file.size)}・{saving === file.id ? '取り寄せています…' : HINT[file.access]}</span>
        </span>
        {file.access === 'view' ? <Eye aria-hidden className={styles.icon} /> : file.access === 'save' ? <Download aria-hidden className={styles.icon} /> : null}
      </>
      if (file.access === 'shop_mail') return <div key={file.id} className={styles.file}>{inner}</div>
      return <button key={file.id} type="button" className={styles.file} disabled={disabled || Boolean(lockedReason) || saving !== null} title={lockedReason}
        aria-label={`${file.filename} を${file.access === 'view' ? '見る' : '保存する'}`} onClick={() => { if (file.access === 'view') { setFailed(null); setOpen(file) } else void save(file) }}>{inner}</button>
    })}
    {failed && !open ? <Notice tone="warn" action={failed.code === 'LOGIN_FAILED' && canConnect ? <Button size="compact" href="/settings/connections?open=mail">つなぎ直す</Button> : undefined}>{failed.text}</Notice> : null}
    {open ? <FileViewer key={open.id} accountId={accountId} file={open} saving={saving === open.id} saveError={failed?.id === open.id ? failed.text : ''} canConnect={canConnect} onSave={() => void save(open)} onClose={() => setOpen(null)} /> : null}
  </div>
}

/** 写真と PDF を窓の中で見る。閉じると、取り寄せた中身はブラウザからも消える。 */
function FileViewer({ accountId, file, saving, saveError, canConnect, onSave, onClose }: {
  accountId: string; file: AccountEmailAttachment; saving: boolean; saveError: string; canConnect: boolean; onSave: () => void; onClose: () => void
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [turn, setTurn] = useState(0)
  const image = file.contentType.startsWith('image/')
  const held = useRef<string | null>(null)
  useEffect(() => {
    const request = new AbortController()
    setFailure(null)
    api.accountEmail.viewAttachment(accountId, file.id, request.signal).then((blob) => {
      if (request.signal.aborted) return
      held.current = URL.createObjectURL(blob)
      setUrl(held.current)
    }).catch((error: unknown) => {
      if (request.signal.aborted) return
      setFailure(failureOf(error))
    })
    return () => { request.abort(); if (held.current) URL.revokeObjectURL(held.current); held.current = null }
  }, [accountId, file.id, turn])
  return <Dialog open title={file.filename} description={file.kept ? formatSize(file.size) : `${formatSize(file.size)}・musubo には保存されません`} designWidth={720}
    cancelLabel="閉じる" confirmLabel="保存する" confirmDisabled={!url} busy={saving} error={saveError || undefined} onConfirm={failure ? undefined : onSave} onCancel={onClose}>
    {failure ? <Notice tone="warn" action={failure.code === 'FILE_UNSAFE' ? undefined
      : failure.code === 'LOGIN_FAILED' ? canConnect && <Button size="compact" href="/settings/connections?open=mail">つなぎ直す</Button>
        : <Button size="compact" onClick={() => setTurn((value) => value + 1)}>もう一度取り寄せる</Button>}>{failure.text}</Notice>
      : !url ? <div className={styles.stage} role="status"><span className="text-body text-ink-secondary">{file.kept ? '読み込んでいます…' : 'お店のメールから取り寄せています…'}</span></div>
        : image ? <div className={styles.stage}><img src={url} alt={file.filename} className={styles.image} onError={() => setFailure({ code: 'FILE_UNSAFE', text: REASON.FILE_UNSAFE! })} /></div>
          : <><iframe src={url} title={file.filename} className={styles.pdf} /><div className={styles.pdfPhone}><FileText aria-hidden className={styles.icon} /><p className="text-body">PDFは別の画面で開きます。</p><Button href={url} external>PDFを開く</Button></div></>}
  </Dialog>
}
