'use client'

import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { NenColumn, NenColumnUpdateInput } from '@/lib/api'
import { ApiError } from '@/lib/api'
import Dialog from '@/components/shared/dialog'
import DateTimeField from '@/components/shared/date-time-field'
import { Field, FieldError } from '@/components/shared/form-controls'
import MediaSlot from '@/components/shared/media-slot'
import { uploadImageFile } from '@/components/shared/media-library-upload'
import { OverlayDepthContext } from '@/components/shared/overlay-utils'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { TextField } from '@/components/shared/text-field'
import { focusFormField } from '@/lib/use-field-validation'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import {
  CATEGORY_MAX,
  EMPTY_DRAFT,
  EXCERPT_MAX,
  TITLE_MAX,
  failureOf,
  publishedAtIso,
  validateDraft,
  type ColumnDraft,
} from './column-form'

type EditValues = {
  title: string
  category: string
  excerpt: string
  articleUrl: string
  imageUrl: string
  publishedAt: string
}

function isoToJstLocal(iso: string | null): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const jst = new Date(ms + 9 * 60 * 60 * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${jst.getUTCFullYear()}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())}T${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}`
}

function initialValuesOf(column: NenColumn | null): EditValues {
  if (!column) {
    return { title: '', category: '', excerpt: '', articleUrl: '', imageUrl: '', publishedAt: '' }
  }
  return {
    title: column.title ?? '',
    category: column.category ?? '',
    excerpt: column.excerpt ?? '',
    articleUrl: column.articleUrl ?? '',
    imageUrl: column.imageUrl ?? '',
    publishedAt: isoToJstLocal(column.publishedAt),
  }
}

export function ColumnEditDialog({ column, busy, onCancel, onSave }: {
  column: NenColumn | null
  busy: boolean
  onCancel: () => void
  onSave: (column: NenColumn, input: NenColumnUpdateInput) => Promise<void>
}) {
  const saveErrors = useSaveFormErrors()
  const fieldId = useId()
  const baseValues = useMemo(() => initialValuesOf(column), [column])
  const [values, setValues] = useState<EditValues>(baseValues)
  const [touched, setTouched] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const depth = useContext(OverlayDepthContext)

  useEffect(() => {
    setValues(baseValues)
    setTouched(false)
    setSubmitError('')
  }, [baseValues])

  const dirty = column !== null && JSON.stringify(values) !== JSON.stringify(baseValues)
  const guard = useUnsavedGuard({ dirty: dirty || busy, busy, onDiscard: onCancel })
  const current = useRef({ busy, target: guard.leaveTarget })
  current.current = { busy, target: guard.leaveTarget }
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const discardAndLeave = () => {
    const target = guard.leaveTarget
    if (!alive.current || current.current.busy || !target || current.current.target !== target) return
    current.current.target = null
    guard.disarm()
    guard.confirmLeave()
  }

  const draft: ColumnDraft = {
    ...EMPTY_DRAFT,
    title: values.title,
    category: values.category,
    excerpt: values.excerpt,
    articleUrl: values.articleUrl,
    imageUrl: values.imageUrl,
    publishedAt: values.publishedAt,
  }
  const errors = validateDraft(draft)
  const errorFor = (field: keyof EditValues) => (touched ? errors.find((item) => item.field === field)?.message : undefined)
  const set = (patch: Partial<EditValues>) => setValues((prev) => ({ ...prev, ...patch }))

  const handleSave = async () => {
    if (!column || busy) return
    setTouched(true)
    setSubmitError('')
    if (errors.length > 0) {
      focusFormField(`${fieldId}-${errors[0].field}`)
      return
    }
    try {
      await onSave(column, {
        title: values.title.trim(),
        category: values.category.trim(),
        excerpt: values.excerpt.trim(),
        articleUrl: values.articleUrl.trim(),
        imageUrl: values.imageUrl.trim() ? values.imageUrl.trim() : null,
        publishedAt: publishedAtIso(values.publishedAt),
        expectedUpdatedAt: column.updatedAt,
      })
      guard.disarm()
      onCancel()
    } catch (caught) {
      if (!alive.current) return
      const fieldFailure = saveErrors.capture(caught)
      if (!fieldFailure) {
        if (caught instanceof ApiError && caught.code === 'version_conflict') {
          setSubmitError('ほかの人が先にこのコラムを変更しました。画面を読み直して確認してください。')
        } else if (caught instanceof ApiError && caught.code === 'column_not_draft') {
          setSubmitError('配信予約済み・送信済みのコラムは編集できません。')
        } else {
          const status = caught instanceof ApiError ? caught.status : undefined
          const code = caught instanceof ApiError ? caught.code : undefined
          setSubmitError(failureOf({ status, code }).message)
        }
      }
    }
  }

  return (
    <SaveErrorScope errors={saveErrors}>
      <Dialog
        open={column !== null}
        dirty={false}
        contentLayout="form"
        title="コラムを編集"
        confirmLabel="保存する"
        cancelLabel="キャンセル"
        busy={busy}
        busyLabel="保存しています…"
        error={submitError || undefined}
        onConfirm={() => void handleSave()}
        onCancel={() => {
          if (busy) return
          guard.guarded(onCancel, 'close')
        }}
      >
        <div className="space-y-4">
          <Field label="題名" htmlFor={`${fieldId}-title`} required>
            <SaveErrorField names={['title']}>
              <TextField
                id={`${fieldId}-title`}
                value={values.title}
                maxLength={TITLE_MAX}
                invalid={Boolean(errorFor('title'))}
                aria-describedby={errorFor('title') ? `${fieldId}-title-error` : undefined}
                onChange={(event) => set({ title: event.target.value })}
              />
            </SaveErrorField>
            <FieldError id={`${fieldId}-title-error`}>{errorFor('title')}</FieldError>
          </Field>
          <Field label="分類" htmlFor={`${fieldId}-category`}>
            <SaveErrorField names={['category']}>
              <TextField
                id={`${fieldId}-category`}
                value={values.category}
                maxLength={CATEGORY_MAX}
                placeholder="例：季節のこと"
                invalid={Boolean(errorFor('category'))}
                aria-describedby={errorFor('category') ? `${fieldId}-category-error` : undefined}
                onChange={(event) => set({ category: event.target.value })}
              />
            </SaveErrorField>
            <FieldError id={`${fieldId}-category-error`}>{errorFor('category')}</FieldError>
          </Field>
          <Field label="概要" htmlFor={`${fieldId}-excerpt`}>
            <SaveErrorField names={['excerpt']}>
              <TextField
                id={`${fieldId}-excerpt`}
                value={values.excerpt}
                maxLength={EXCERPT_MAX}
                invalid={Boolean(errorFor('excerpt'))}
                aria-describedby={errorFor('excerpt') ? `${fieldId}-excerpt-error` : undefined}
                onChange={(event) => set({ excerpt: event.target.value })}
              />
            </SaveErrorField>
            <FieldError id={`${fieldId}-excerpt-error`}>{errorFor('excerpt')}</FieldError>
          </Field>
          <Field label="記事の URL" htmlFor={`${fieldId}-articleUrl`} required>
            <SaveErrorField names={['articleUrl', 'article_url']}>
              <TextField
                id={`${fieldId}-articleUrl`}
                value={values.articleUrl}
                placeholder="https://example.com/columns/..."
                invalid={Boolean(errorFor('articleUrl'))}
                aria-describedby={errorFor('articleUrl') ? `${fieldId}-articleUrl-error` : undefined}
                onChange={(event) => set({ articleUrl: event.target.value })}
              />
            </SaveErrorField>
            <FieldError id={`${fieldId}-articleUrl-error`}>{errorFor('articleUrl')}</FieldError>
          </Field>
          <div id={`${fieldId}-imageUrl`} tabIndex={-1}>
            <Field label="画像">
              <SaveErrorField names={['imageUrl', 'image_url']}>
                <MediaSlot
                  size="compact"
                  title="画像を追加"
                  previewAlt="コラムの画像"
                  value={values.imageUrl || null}
                  accept="image/jpeg,image/png"
                  maxBytes={10 * 1024 * 1024}
                  error={errorFor('imageUrl') || undefined}
                  upload={uploadImageFile}
                  onChange={(url) => set({ imageUrl: url ?? '' })}
                />
              </SaveErrorField>
            </Field>
          </div>
          <Field label="公開日時" htmlFor={`${fieldId}-publishedAt`}>
            <SaveErrorField names={['publishedAt', 'published_at']}>
              <DateTimeField
                id={`${fieldId}-publishedAt`}
                aria-label="公開日時"
                value={values.publishedAt}
                invalid={Boolean(errorFor('publishedAt'))}
                onChange={(value) => set({ publishedAt: value })}
              />
            </SaveErrorField>
            <FieldError id={`${fieldId}-publishedAt-error`}>{errorFor('publishedAt')}</FieldError>
          </Field>
        </div>
      </Dialog>
      <OverlayDepthContext.Provider value={depth + 1}>
        <UnsavedLeaveDialog
          action={guard.leaveTarget?.kind === 'action' ? guard.leaveTarget.intent : undefined} open={guard.leaveTarget !== null}
          subject="コラムの入力内容"
          busy={busy}
          onConfirm={discardAndLeave}
          onCancel={guard.cancelLeave}
        />
      </OverlayDepthContext.Provider>
    </SaveErrorScope>
  )
}
