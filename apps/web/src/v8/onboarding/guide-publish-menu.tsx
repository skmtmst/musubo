'use client'

import { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import type { RichMenuGroupListItem } from '@/lib/api/types/rich-menus'
import { classifyApiFailure, describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import styles from './guide-publish-menu.module.css'

type Draft = Pick<RichMenuGroupListItem, 'id' | 'name' | 'size' | 'thumbnailR2Key' | 'isDefaultForAll' | 'folderId'>
type Loaded =
  | { state: 'loading' | 'empty' }
  | { state: 'error'; error: unknown }
  | { state: 'ready'; drafts: Draft[]; current: string | null }
/** page は直す先のページ。ボタンの先のフォームが未公開のときだけ出す。 */
type Failure = { message: string; connection: boolean; page?: { href: string; label: string } }

/** ボタンの先のフォームが使えないときに Worker が返す、直す先のページ。 */
function formNotReady(caught: unknown): { formId: string; formName: string } | null {
  if (!(caught instanceof ApiError) || caught.status !== 409 || caught.code !== 'RICH_MENU_FORM_NOT_READY') return null
  const data = caught.data as { formId?: unknown; formName?: unknown } | null | undefined
  return data && typeof data.formId === 'string' && typeof data.formName === 'string' ? { formId: data.formId, formName: data.formName } : null
}

const CONFIRM_TITLE = 'リッチメニューを公開しますか？'
const DONE_TITLE = 'リッチメニューを公開しました'

/** はじめにやることの中で、選んだリッチメニューを公開して、すべての友だちのトークに出す。 */
export function GuidePublishMenu({ accountId, onLater, onPublished, onDone }: {
  accountId: string
  onLater: () => void
  /** 公開できた合図。済みの数え直しに使う。 */
  onPublished: () => void
  onDone: () => void
}) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [done, setDone] = useState<Draft | null>(null)
  const saveErrors = useSaveFormErrors()
  const mounted = useRef(true)
  /** LINEへの登録まで済んだメニュー。やり直しでは表示先の切り替えだけを行う。 */
  const registered = useRef<string | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    let current = true
    void api.richMenuGroups.list(accountId).then(response => {
      if (!current) return
      if (!response.success || !Array.isArray(response.data)) throw new Error('リッチメニューを読み込めませんでした')
      const own = response.data.filter(item => item.accountId === accountId)
      const drafts = own.filter(item => item.status === 'draft' && !item.publishingAt)
      if (drafts.length === 0) { setLoaded({ state: 'empty' }); return }
      setLoaded({ state: 'ready', drafts, current: own.find(item => item.status === 'published' && item.isDefaultForAll)?.name ?? null })
      setChosen(value => drafts.some(item => item.id === value) ? value : drafts[0].id)
    }).catch(error => { if (current) setLoaded({ state: 'error', error }) })
    return () => { current = false }
  }, [accountId, attempt])

  const drafts = loaded.state === 'ready' ? loaded.drafts : []
  const draft = done ?? drafts.find(item => item.id === chosen) ?? null

  const publish = async () => {
    if (busy || !draft) return
    setBusy(true)
    setFailure(null)
    saveErrors.reset()
    try {
      if (registered.current !== draft.id) {
        const response = await api.richMenuGroups.publish(draft.id, crypto.randomUUID())
        if (!response.success) throw new Error(response.error ?? 'publish failed')
        registered.current = draft.id
      }
      if (!draft.isDefaultForAll) {
        const response = await api.richMenuGroups.applyToTag(draft.id, { mode: 'set-default' })
        if (!response.success) throw new Error(response.error ?? 'set-default failed')
      }
      if (!mounted.current) return
      setDone(draft)
      onPublished()
    } catch (caught) {
      if (mounted.current && !saveErrors.capture(caught)) {
        const kind = classifyApiFailure(caught)
        const form = formNotReady(caught)
        setFailure({
          message: registered.current === draft.id
            ? 'LINEには登録できましたが、すべての友だちのトークに出せませんでした。もう一度試してください。'
            : describeApiFailure(caught, '公開', { scope: 'store' }),
          // 409 は下書きの側の理由（未公開のページ・実機の確認）。LINEの接続を疑わせない。
          connection: kind === 'retryable' && !(caught instanceof ApiError && caught.status === 409),
          ...(form ? { page: {
            href: '/form-submissions/edit?' + new URLSearchParams({ id: form.formId, returnAccount: accountId }),
            label: `${form.formName}のページを開く`,
          } } : {}),
        })
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const title = done ? DONE_TITLE : CONFIRM_TITLE
  const image = draft?.thumbnailR2Key ?? null
  return (
    <Dialog open designNode="Hg6Zl" designWidth={540} exactDesignWidth title={title}
      headerIcon={false} designLayout="stacked-centered" designMinHeight={draft && image ? 510 : undefined}
      titleContent={<span className={styles.heading}>
        {done ? <span className={styles.mark} aria-hidden="true"><Check size={28} /></span> : null}
        <span>{title}</span>
      </span>}
      description={done ? 'すべての友だちのトークに表示されます。' : undefined}
      busy={busy} onCancel={done ? onDone : onLater} showCloseButton plainCloseButton footerDivider={false}
      footer={<DialogActions align="center">
        {done ? <Button variant="primary" onClick={onDone}>次へ</Button> : <>
          <Button onClick={onLater} disabled={busy}>あとで</Button>
          {failure?.connection ? <Button href={'/accounts/detail?' + new URLSearchParams({ id: accountId })} external>LINEの接続を確認する</Button> : null}
          {failure?.page ? <Button href={failure.page.href} external>{failure.page.label}</Button> : null}
          <Button variant="primary" onClick={() => void publish()} disabled={busy || !draft} busy={busy} busyLabel="公開しています…">{failure ? 'もう一度試す' : '公開する'}</Button>
        </>}
      </DialogActions>}
    >
      <SaveErrorScope errors={saveErrors}>
        <div className={styles.preview} data-guide-publish-menu="">
          {loaded.state === 'loading' ? <ListState kind="loading" /> : null}
          {loaded.state === 'error' ? <ListState kind="error" error={loaded.error} onRetry={() => {
            setLoaded({ state: 'loading' })
            setAttempt(value => value + 1)
          }} /> : null}
          {loaded.state === 'empty' && !done ? <p className="text-body">公開できる下書きがありません。</p> : null}
          {!done && drafts.length > 1 ? <EntitySelect kind="rich_menu" accountId={accountId} label="公開するメニュー" aria-label="公開するメニュー" size="full" value={chosen} disabled={busy}
            onChange={value => { setChosen(value); setFailure(null) }} options={drafts.map(item => ({ ...entityOptionMetadata(item), value: item.id, label: item.name }))} /> : null}
          {draft ? <figure className={styles.menu}>
            {image ? <img className={styles.image} src={api.richMenuGroups.imageUrl(image)}
              alt={draft.name} data-size={draft.size} width={2500} height={draft.size === 'compact' ? 843 : 1686} />
              : <figcaption>{draft.name}</figcaption>}
          </figure> : null}
          {draft && !done ? <dl className={styles.facts}>
            <div><dt>表示先</dt><dd>すべての友だち（既定のメニュー）</dd></div>
            {loaded.state === 'ready' && loaded.current ? <div><dt>今のメニュー</dt><dd>{`「${loaded.current}」と入れ替わります`}</dd></div> : null}
          </dl> : null}
          {failure && !done ? <div className={styles.notice}><Notice tone="danger" role="alert" heading="公開できませんでした">{failure.message}</Notice></div> : null}
        </div>
      </SaveErrorScope>
    </Dialog>
  )
}
