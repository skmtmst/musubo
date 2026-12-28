'use client'

import { useEffect, useState } from 'react'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import {
  SaveConflictBand,
  SaveConflictCompareDialog,
  isSaveConflict,
  saveConflictTitle,
  useSaveConflict,
  type SaveConflictDiffLine,
} from '@/components/shared/save-conflict'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { TextArea, TextField } from '@/components/shared/text-field'
import { notifySaved } from '@/components/shared/toast'
import { bookingPassPlansApi, type PassSalesDisclosure } from '@/lib/api/helpers/gap3'
import { failureText } from './words'
import styles from './passes.module.css'

type DisclosureFields = {
  seller_name: string
  responsible_name: string
  address: string
  phone: string
  email: string
  refund_policy: string
}

type FieldKey = keyof DisclosureFields
type FieldErrors = Partial<Record<FieldKey, string>>

const FIELD_META: ReadonlyArray<{ key: FieldKey; label: string; multiline?: boolean }> = [
  { key: 'seller_name', label: '販売事業者名' },
  { key: 'responsible_name', label: '運営統括責任者' },
  { key: 'address', label: '所在地' },
  { key: 'phone', label: '電話番号' },
  { key: 'email', label: 'メールアドレス' },
  { key: 'refund_policy', label: '利用条件・返金特約', multiline: true },
]

function toFields(disclosure: PassSalesDisclosure | null): DisclosureFields {
  return {
    seller_name: disclosure?.seller_name ?? '',
    responsible_name: disclosure?.responsible_name ?? '',
    address: disclosure?.address ?? '',
    phone: disclosure?.phone ?? '',
    email: disclosure?.email ?? '',
    refund_policy: disclosure?.refund_policy ?? '',
  }
}

function validateDisclosure(values: DisclosureFields): FieldErrors {
  const found: FieldErrors = {}
  for (const { key, label } of FIELD_META) {
    const trimmed = values[key].trim()
    if (!trimmed) found[key] = `${label}を入れてください。`
    else if (trimmed.length > 2000) found[key] = `${label}は 2,000 文字以内で入れてください。`
  }
  return found
}

function diffLines(draft: DisclosureFields, latest: PassSalesDisclosure | null): SaveConflictDiffLine[] | null {
  if (!latest) return null
  const lines: SaveConflictDiffLine[] = []
  for (const { key, label } of FIELD_META) {
    const mine = draft[key].trim()
    const theirs = (latest[key] ?? '').trim()
    if (mine !== theirs) {
      lines.push({ kind: 'change', text: `${label}：最新「${theirs || '—'}」／入力中「${mine || '—'}」` })
    }
  }
  return lines.length > 0 ? lines : [{ text: '最新の内容と入力中の内容に違いはありません。' }]
}

export default function DisclosureDialog({
  open,
  accountId,
  initial,
  onSaved,
  onReloaded,
  onClose,
}: {
  open: boolean
  accountId: string
  initial: PassSalesDisclosure | null
  onSaved: (next: PassSalesDisclosure) => void
  onReloaded: (latest: PassSalesDisclosure | null) => void
  onClose: () => void
}) {
  const [values, setValues] = useState<DisclosureFields>(() => toFields(initial))
  const [version, setVersion] = useState<number>(initial?.version ?? 0)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const errorsScope = useSaveFormErrors()

  const conflict = useSaveConflict<PassSalesDisclosure>({
    contextKey: `${accountId}:${open ? '1' : '0'}`,
    fetchLatest: async () => {
      const latest = await bookingPassPlansApi.disclosure(accountId)
      return latest.success ? latest.data : null
    },
    reload: async () => {
      const latest = await bookingPassPlansApi.disclosure(accountId)
      if (!latest.success) return
      onReloaded(latest.data)
      setValues(toFields(latest.data))
      setVersion(latest.data?.version ?? 0)
      setFieldErrors({})
      setMessage('')
      conflict.clear()
    },
  })

  const wasOpen = useState(() => ({ current: false }))[0]
  useEffect(() => {
    if (!open) {
      wasOpen.current = false
      return
    }
    if (wasOpen.current) return
    wasOpen.current = true
    setValues(toFields(initial))
    setVersion(initial?.version ?? 0)
    setFieldErrors({})
    setMessage('')
    conflict.clear()
    errorsScope.reset()
  }, [open, initial, wasOpen, conflict.clear])

  const updateField = (key: FieldKey, nextValue: string) => {
    setMessage('')
    setValues((prev) => ({ ...prev, [key]: nextValue }))
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const copy = { ...prev }
        delete copy[key]
        return copy
      })
    }
  }

  const handleSave = async () => {
    if (busy) return
    const found = validateDisclosure(values)
    setFieldErrors(found)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    setMessage('')
    try {
      const response = await bookingPassPlansApi.saveDisclosure(accountId, {
        seller_name: values.seller_name.trim(),
        responsible_name: values.responsible_name.trim(),
        address: values.address.trim(),
        phone: values.phone.trim(),
        email: values.email.trim(),
        refund_policy: values.refund_policy.trim(),
        expectedVersion: version,
      })
      if (!response.success) throw new Error('save_disclosure_failed')
      conflict.clear()
      notifySaved('特定商取引法に基づく表記を保存しました。')
      onSaved(response.data)
      onClose()
    } catch (reason) {
      if (isSaveConflict(reason)) {
        // 時刻が読めない時は時刻なしでぶつかりの帯を出す。
        const latest = await bookingPassPlansApi.disclosure(accountId).catch(() => null)
        conflict.mark((latest?.success && latest.data?.updated_at) || '')
      } else if (!errorsScope.capture(reason)) {
        setMessage(failureText(reason, '表記を保存する'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <SaveErrorScope errors={errorsScope}>
      <Dialog
        open={open}
        contentLayout="form"
        title="特定商取引法に基づく表記"
        description="LINEで回数券を販売する際に必要な事業者の表記です。すべての項目を入力して保存してください。"
        confirmLabel="表記を保存する"
        busy={busy}
        onConfirm={() => void handleSave()}
        onCancel={onClose}
      >
        <div className={styles.disclosureForm}>
          {conflict.conflict ? (
            <SaveConflictBand
              reloadVariant="secondary"
              title={saveConflictTitle(conflict.conflict.updatedAt, '特定商取引法に基づく表記', '')}
              compareBusy={conflict.compareBusy}
              onCompare={() => void conflict.compare()}
              onReload={() => void conflict.reloadLatest()}
            />
          ) : null}
          {message ? <Notice tone="danger" message={message} /> : null}
          {FIELD_META.map(({ key, label, multiline }) => (
            <Field key={key} label={label} required error={fieldErrors[key]}>
              {multiline ? (
                <SaveErrorField names={[key]}>
                  <TextArea
                    aria-label={label}
                    rows={3}
                    maxLength={2000}
                    value={values[key]}
                    onChange={(event) => updateField(key, event.target.value)}
                  />
                </SaveErrorField>
              ) : (
                <SaveErrorField names={[key]}>
                  <TextField
                    aria-label={label}
                    maxLength={2000}
                    value={values[key]}
                    onChange={(event) => updateField(key, event.target.value)}
                  />
                </SaveErrorField>
              )}
            </Field>
          ))}
        </div>
      </Dialog>
      <SaveConflictCompareDialog
        open={conflict.compareOpen}
        busy={conflict.compareBusy}
        error={conflict.compareError || undefined}
        lines={diffLines(values, conflict.latest)}
        onReload={() => void conflict.reloadLatest()}
        onCancel={conflict.closeCompare}
      />
    </SaveErrorScope>
  )
}
