'use client'

import { useState } from 'react'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import { TextField } from '@/components/shared/text-field'
import { describeApiFailure } from '@/components/shared/api-error-message'

/** 0〜20%、0.1% きざみ。予約のお支払いの利用料と同じ決まり。 */
export const deliveryRateOk = (value: string) => /^\d{1,2}(\.\d)?$/.test(value) && Number(value) <= 20

export function DeliveryRateDialog({ percent, onSave, onClose }: { percent: number | null; onSave: (change: { percent: number; reason: string }) => Promise<unknown>; onClose: () => void }) {
  const [value, setValue] = useState(percent == null ? '' : String(percent))
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ok = deliveryRateOk(value)
  const save = async () => {
    setBusy(true); setError('')
    try { await onSave({ percent: Number(value), reason: reason.trim() }) } catch (cause) { setError(describeApiFailure(cause, '変更')); setBusy(false) }
  }
  return <Dialog open title="デリバリーの利用料を変える" description="商品の代金にかけます。配達料にはかけません。" contentLayout="form" designWidth={520} cancelLabel="キャンセル" confirmLabel="変更する" onCancel={onClose}
    busy={busy} error={error || undefined} onConfirm={() => void save()} confirmDisabled={!ok || !reason.trim()} confirmDisabledReason={ok ? '変える理由を入れてください' : '0〜20 の数字を入れてください'}>
    <Field label="標準の割合" required><NumberField aria-label="標準の割合" unit="%" value={value} onChange={(event) => setValue(event.target.value)} /></Field>
    <Field label="変える理由" required note="運営の操作の記録に残ります。"><TextField aria-label="変える理由" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /></Field>
    <Notice tone="info">変えた後の注文から効きます。もう受けた注文は変わりません。</Notice>
  </Dialog>
}
