'use client'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BOOKING_NOTICE_KINDS, BOOKING_NOTICE_LABELS, type BookingNoticeKind, type BookingNoticeSettings, type BookingNoticeTemplates } from '@line-crm/shared'
import { bookingNoticeApi, type BookingNoticeTemplateDetail } from '@/lib/api/booking-notice-templates'
import { EntityPickerDialog } from '@/components/shared/entity-picker'
import { toPickerItems, TEMPLATE_CATEGORIES } from '@/components/shared/entity-picker-data'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import TruncatedText from '@/components/shared/truncated-text'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import { SettingsFormRow } from '@/components/shared/settings-form-card'
import { Field } from '@/components/shared/form-controls'
import MessagePhonePreview from '@/components/shared/message-phone-preview'
import { describeApiFailure } from '@/components/shared/api-error-message'
import styles from '../settings.module.css'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'

export function useBookingNoticeTemplates(accountId: string) {
  const saveErrors = useSaveFormErrors()
  const [saved, setSaved] = useState<BookingNoticeSettings | null>(null)
  const [draft, setDraft] = useState<BookingNoticeTemplates>({})
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, BookingNoticeTemplateDetail>>({})
  const [attempt, setAttempt] = useState(0)
  const scope = useRef({ accountId, generation: 0 })
  if (scope.current.accountId !== accountId) scope.current = { accountId, generation: scope.current.generation + 1 }
  const [loadedAccountId, setLoadedAccountId] = useState(accountId)
  useEffect(() => {
    let active = true
    saveErrors.reset(); setLoadedAccountId(accountId); setSaved(null); setDraft({}); setDetails({}); setStatus('loading'); setError(null)
    bookingNoticeApi.get(accountId).then(res => {
      if (!active) return
      if (!res.success) throw new Error('load')
      setSaved(res.data); setDraft(res.data.templates); setStatus('ready')
    }).catch(() => { if (active) setStatus('error') })
    return () => { active = false }
  }, [accountId, attempt, saveErrors])
  const current = loadedAccountId === accountId
  const dirty = current && !!saved && JSON.stringify(draft) !== JSON.stringify(saved.templates)
  async function save() {
    if (!dirty || !saved) return
    const captured = scope.current.generation
    saveErrors.reset(); setError(null)
    try {
      const res = await bookingNoticeApi.save(accountId, saved.version, draft)
      if (scope.current.generation !== captured) return
      if (!res.success) throw new Error('お知らせの設定を保存できませんでした')
      setSaved(previous => ({ ...res.data, defaultPreviews: previous?.defaultPreviews })); setDraft(res.data.templates); setError(null)
    } catch (cause) {
      if (scope.current.generation !== captured) return
      const message = describeApiFailure(cause, 'お知らせの保存')
      if (!saveErrors.capture(cause)) setError(message)
      throw cause
    }
  }
  return { saveErrors, accountId, saved: current ? saved : null, draft: current ? draft : {}, setDraft, status: current ? status : 'loading' as const, dirty, error, setError, details: current ? details : {}, setDetails, save,
    reset: () => { saveErrors.reset(); setDraft(saved?.templates ?? {}); setError(null) }, reload: () => setAttempt(value => value + 1) }
}

type Control = ReturnType<typeof useBookingNoticeTemplates>
export function BookingNoticeTemplates({ control, canEdit, busy = false, onPreview }: { control: Control; canEdit: boolean; busy?: boolean; onPreview?: (node: ReactNode | null) => void }) {
  const [folders, setFolders] = useState<{ id: string; name: string; color?: string | null }[]>([])
  const [picker, setPicker] = useState<BookingNoticeKind | null>(null)
  const [preview, setPreview] = useState<BookingNoticeKind>('approved')
  const [options, setOptions] = useState<BookingNoticeTemplateDetail[]>([])
  const [optionsAccountId, setOptionsAccountId] = useState(control.accountId)
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  const scopedOptions = optionsAccountId === control.accountId ? options : []
  const [loading, setLoading] = useState(false)
  const [openingKind, setOpeningKind] = useState<BookingNoticeKind | null>(null)
  const [picking, setPicking] = useState(false)
  const scope = useRef({ accountId: control.accountId, canEdit, busy, generation: 0 })
  scope.current = { accountId: control.accountId, canEdit, busy, generation: scope.current.generation + (scope.current.accountId === control.accountId ? 0 : 1) }
  useEffect(() => { setPicker(null); setOptions([]); setPreview('approved'); setLoading(false); setOpeningKind(null); setPicking(false) }, [control.accountId])
  // 一覧は公開版だけを使う。保存済みの見本もここから読み、下書きは出さない。
  useEffect(() => {
    if (!control.saved || !Object.keys(control.saved.templates).length) return
    let active = true
    setCatalogStatus('loading')
    bookingNoticeApi.candidates(control.accountId).then(res => {
      if (!active) return
      if (!res.success) throw new Error('load')
      setOptionsAccountId(control.accountId); setCatalogStatus('ready')
      setFolders(res.data.folders)
      const candidates = res.data.templates
      setOptions(candidates.map(row => ({ ...row, messageBubbles: row.messageBubbles ?? null })))
    }).catch(() => { if (active) setCatalogStatus('error') })
    return () => { active = false }
  }, [control.accountId, control.saved, catalogAttempt])
  async function open(kind: BookingNoticeKind) {
    if (!canEdit || busy || loading) return
    const captured = control.accountId, generation = scope.current.generation
    setLoading(true); setOpeningKind(kind); control.setError(null)
    try {
      const res = await bookingNoticeApi.candidates(captured)
      if (scope.current.generation !== generation || !scope.current.canEdit) return
      if (!res.success) throw new Error('load')
      setOptionsAccountId(captured); setCatalogStatus('ready')
      setFolders(res.data.folders)
      setOptions(res.data.templates.map(row => ({ ...row, messageBubbles: row.messageBubbles ?? null })))
      setPicker(kind)
    } catch { if (scope.current.generation === generation) control.setError('テンプレートを読み込めませんでした。もう一度選び直してください。') }
    finally { if (scope.current.generation === generation) { setLoading(false); setOpeningKind(null) } }
  }
  async function choose(id: string) {
    if (!picker || !canEdit || busy || picking) return
    const captured = control.accountId, kind = picker, generation = scope.current.generation
    setPicking(true); control.setError(null)
    try {
      const res = await bookingNoticeApi.validate(captured, id)
      if (scope.current.generation !== generation || !scope.current.canEdit || scope.current.busy) return
      if (!res.success) throw new Error('このテンプレートは使えません')
      control.setDetails(previous => ({ ...previous, [id]: res.data }))
      control.setDraft(previous => ({ ...previous, [kind]: id }))
      setPreview(kind); setPicker(null)
    } catch (cause) { if (scope.current.generation === generation) control.setError(describeApiFailure(cause, 'テンプレートの確認')) }
    finally { if (scope.current.generation === generation) setPicking(false) }
  }
  const selectedId = control.draft[preview]
  const unavailablePreview = !!selectedId && control.saved?.unavailable.includes(preview) && control.saved.templates[preview] === selectedId
  const detail = selectedId && !unavailablePreview ? control.details[selectedId] ?? scopedOptions.find(row => row.id === selectedId) : null
  const previewNode = useMemo(() => (
    selectedId && !unavailablePreview && !detail ? <ListState kind={catalogStatus === 'error' ? 'error' : 'loading'} title={catalogStatus === 'error' ? 'テンプレートの見本を読み込めませんでした' : undefined} onRetry={() => setCatalogAttempt(value => value + 1)} /> : <MessagePhonePreview messageType={detail?.messageType ?? 'text'} messageContent={detail?.messageContent ?? control.saved?.defaultPreviews?.[preview] ?? ''}
          messageBubbles={detail?.messageBubbles} tokenNames={{ vars: { staff_name: '見本の担当者', menu_name: '見本のメニュー' } }} title={BOOKING_NOTICE_LABELS[preview]} caption={detail ? '差し込みは見本の値です' : selectedId && !unavailablePreview ? 'テンプレートの見本を読み込めませんでした' : 'いつもの文面（種類に応じた案内を送ります）'} />
  ), [selectedId, unavailablePreview, detail, preview, catalogStatus, control.saved?.defaultPreviews])
  useEffect(() => { onPreview?.(previewNode); return () => onPreview?.(null) }, [onPreview, previewNode])
  return <SaveErrorScope errors={control.saveErrors}><Card layout="vertical" padding="roomy" gap="normal">
    <h2 className={styles.sectionTitle}>お知らせの文面</h2>
    <Notice tone="info">公開済みのテンプレートから選べます。選んでいない種類は、いつもの文面で送ります。テンプレートを選んだときは、イベントの「末尾に足す文」は付けません。</Notice>
    {control.saved?.usesApprovedRestaurantFollowup ? <Notice tone="info">来店フォローは承認済みのシナリオ・リマインダの本文で送ります</Notice> : null}
    {control.status === 'loading' ? <ListState kind="loading" /> : control.status === 'error' ? <ListState kind="error" title="お知らせの設定を読み込めませんでした" onRetry={control.reload} /> : <>
      <SettingsFormRow layout={onPreview ? undefined : "columns"}>
        <div className={styles.tabStack}>
          {BOOKING_NOTICE_KINDS.map(kind => {
            const id = control.draft[kind]
            const unavailable = !!id && id === control.saved?.templates[kind] && control.saved.unavailable.includes(kind)
            const name = id ? control.details[id]?.name ?? scopedOptions.find(row => row.id === id)?.name ?? control.saved?.names[kind] ?? '選んだテンプレート' : 'いつもの文面'
            return <Field key={kind} label={BOOKING_NOTICE_LABELS[kind]} optional={false}>
              <SettingsFormRow layout="compact">
                <Button fullWidth actionWording={false} onClick={() => setPreview(kind)} title={name}><TruncatedText value={name} /></Button>
                <SaveErrorField names={[kind, `templates.${kind}`]}><Button aria-label="テンプレートを選ぶ" lockedReason={!canEdit ? '予約の設定を変える権限がありません' : undefined} disabled={busy || loading || picking} busy={openingKind === kind} busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => open(kind)}>テンプレートを選ぶ</Button></SaveErrorField>
                {id ? <Button lockedReason={!canEdit ? '予約の設定を変える権限がありません' : undefined} disabled={busy || picking} onClick={() => {
                  if (!canEdit || busy) return
                  control.setDraft(previous => { const next = { ...previous }; delete next[kind]; return next }); setPreview(kind)
                }}>いつもの文面に戻す</Button> : null}
              </SettingsFormRow>
              {unavailable ? <Notice tone="warn">選んだテンプレートが使えないので、いつもの文面で送っています</Notice> : null}
            </Field>
          })}
        </div>
        {onPreview ? null : previewNode}
      </SettingsFormRow>
      <Notice tone="info">テンプレート編集の［その他］から「予約のお知らせ」の差し込みを入れられます。日時・メニュー（コース）・担当者・人数・店名・予約の確認／変更URLに対応しています。</Notice>
    </>}
    {control.error && !picker ? <Notice tone="danger">{control.error} 入力は残っています。</Notice> : null}
    {picker ? <EntityPickerDialog title="テンプレートを選ぶ" items={toPickerItems('template', scopedOptions)} folders={folders} categories={TEMPLATE_CATEGORIES.filter(category => scopedOptions.some(row => row.messageType === category.id))} error={control.error ?? undefined} busy={picking} preview={item => {
      const row = scopedOptions.find(option => option.id === item?.id)
      return <MessagePhonePreview messageType={row?.messageType ?? 'text'} messageContent={row?.messageContent ?? ''} messageBubbles={row?.messageBubbles} tokenNames={{ vars: { staff_name: '見本の担当者' } }} caption="差し込みは見本の値です" />
    }} initialId={control.draft[picker]} confirmLabel={picking ? '確認しています…' : 'このテンプレートを使う'} confirmDisabled={picking || busy}
      confirmLockedReason={!canEdit ? '予約の設定を変える権限がありません' : undefined} canChangeNow={() => scope.current.accountId === control.accountId && scope.current.canEdit && !scope.current.busy}
      onConfirm={id => void choose(id)} onCancel={() => { if (!picking) setPicker(null) }} /> : null}
  </Card></SaveErrorScope>
}
