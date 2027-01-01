'use client'
import { useEffect, useRef, useState } from 'react'
import type { AccountEmailAttachment } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Dialog from '@/components/shared/dialog'
import FileChip, { FileChips, FileStage } from '@/components/shared/file-chip'
import Notice from '@/components/shared/notice'
import { ApiError, api } from '@/lib/api'
import { knownValue } from '@/lib/known-value'
import { formatSize } from './attachments'

const REASON: Record<string, string> = {
  FILE_GONE: 'お店のメールに、このメールが見つかりません。お店のメールで消したか、別の場所に移した可能性があります。',
  LOGIN_FAILED: 'お店のメールに入れませんでした。オーナーか管理者がつなぎ直すと見られます。',
  FILE_UNSAFE: '安全を確かめられないファイルのため、ここでは開けません。お店のメールで見てください。',
}
const failureOf = (error: unknown) => {
  const code = error instanceof ApiError ? error.code ?? '' : ''
  return { code, text: knownValue(REASON, code, 'お店のメールから取り寄せられませんでした。時間をおいて、もう一度お試しください。') }
}
type Failure = ReturnType<typeof failureOf>
const HINT = { view: '見る', save: '保存', shop_mail: 'お店のメールで見てください' } as const

/** 店のメールの添付。中身は musubo に残さず、押した時にお店のメールから取り寄せる。 */
export default function StoreEmailFiles({ accountId, files, disabled, lockedReason, canConnect, onDownload }: {
  accountId: string; files: AccountEmailAttachment[]; disabled: boolean; lockedReason?: string; /** 「連携」でつなぎ直せる人か。 */ canConnect: boolean
  onDownload: (id: string, filename: string) => Promise<void>
}) {
  const [open, setOpen] = useState<AccountEmailAttachment | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [failed, setFailed] = useState<({ id: string } & Failure) | null>(null)
  const download = async (file: AccountEmailAttachment) => {
    setSaving(file.id)
    setFailed(null)
    try { await onDownload(file.id, file.filename) } catch (error) { setFailed({ id: file.id, ...failureOf(error) }) } finally { setSaving(null) }
  }
  return <FileChips>
    {files.map((file) => <FileChip key={file.id} name={file.filename} image={file.contentType.startsWith('image/')}
      note={`${formatSize(file.size)}・${saving === file.id ? '取り寄せています…' : HINT[file.access]}`}
      action={file.access === 'shop_mail' ? undefined : file.access} label={`${file.filename} を${file.access === 'view' ? '見る' : '保存する'}`}
      disabled={disabled || Boolean(lockedReason) || saving !== null} title={lockedReason}
      onPress={() => { if (file.access === 'view') { setFailed(null); setOpen(file) } else void download(file) }} />)}
    {failed && !open ? <Notice tone="warn" action={failed.code === 'LOGIN_FAILED' && canConnect ? <Button size="compact" href="/settings/connections?open=mail">つなぎ直す</Button> : undefined}>{failed.text}</Notice> : null}
    {open ? <FileViewer key={open.id} accountId={accountId} file={open} saving={saving === open.id} saveError={failed?.id === open.id ? failed.text : ''} canConnect={canConnect} onDownload={() => void download(open)} onClose={() => setOpen(null)} /> : null}
  </FileChips>
}

/** 写真と PDF を窓の中で見る。閉じると、取り寄せた中身はブラウザからも消える。 */
function FileViewer({ accountId, file, saving, saveError, canConnect, onDownload, onClose }: {
  accountId: string; file: AccountEmailAttachment; saving: boolean; saveError: string; canConnect: boolean; onDownload: () => void; onClose: () => void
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
    cancelLabel="閉じる" confirmLabel="保存する" confirmDisabled={!url} busy={saving} error={saveError || undefined} onConfirm={failure ? undefined : onDownload} onCancel={onClose}>
    {failure ? <Notice tone="warn" action={failure.code === 'FILE_UNSAFE' ? undefined
      : failure.code === 'LOGIN_FAILED' ? canConnect && <Button size="compact" href="/settings/connections?open=mail">つなぎ直す</Button>
        : <Button size="compact" onClick={() => setTurn((value) => value + 1)}>もう一度取り寄せる</Button>}>{failure.text}</Notice>
      : <FileStage name={file.filename} url={url} image={image} waiting={file.kept ? '読み込んでいます…' : 'お店のメールから取り寄せています…'} onBroken={() => setFailure({ code: 'FILE_UNSAFE', text: REASON.FILE_UNSAFE! })} />}
  </Dialog>
}
