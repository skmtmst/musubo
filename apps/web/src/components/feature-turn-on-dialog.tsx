'use client'

import { useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import { describeSaveFailure } from '@/lib/api/transport/errors'
import { clearFeatureSettingsCache, loadFeatureSettings } from '@/lib/feature-settings-cache'
import { FEATURE_SETTINGS_UPDATED_EVENT, type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import type { FeatureKey } from '@/lib/feature-key'

/** オフの機能を、機能設定へ移らずその場でオンにする確認の窓。変えるのはこの機能だけ。 */
export function FeatureTurnOnDialog({ accountId, feature, name, description, confirmLabel, reason, canManage, lockedReason, onCancel, onTurnedOn }: {
  accountId: string
  feature: FeatureKey
  name: string
  description: string
  confirmLabel: string
  /** 変更の記録に残す理由。 */
  reason: string
  canManage: boolean
  lockedReason?: string
  onCancel: () => void
  onTurnedOn: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const alive = useRef(true)
  const permission = useRef(canManage)
  const saveErrors = useSaveFormErrors()
  permission.current = canManage
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  async function turnOn() {
    if (lock.current || !permission.current) return
    lock.current = true
    setBusy(true)
    setError('')
    saveErrors.reset()
    try {
      // ほかの人の変更を消さないよう、直前の版を読み、この機能だけを変える。
      clearFeatureSettingsCache(accountId)
      const current = await loadFeatureSettings(accountId)
      if (!current.success) throw new Error(current.error || '機能の設定を読み込めませんでした')
      if (!alive.current || !permission.current) return
      if (current.data.features[feature] !== true) {
        const saved = await api.featureSettings.save(accountId, { features: { [feature]: true }, expectedVersion: current.data.version, reason })
        if (!saved.success) throw new Error(saved.error || '機能の設定を保存できませんでした')
      }
      const stillOpen = alive.current
      window.dispatchEvent(new CustomEvent<FeatureSettingsUpdate>(FEATURE_SETTINGS_UPDATED_EVENT, { detail: { accountId } }))
      if (!stillOpen) return
      notifyToast(`${name}をオンにしました`)
      onTurnedOn()
    } catch (e) {
      if (alive.current && !saveErrors.capture(e)) setError(describeSaveFailure(e))
    } finally {
      lock.current = false
      if (alive.current) setBusy(false)
    }
  }

  return (
    <SaveErrorScope errors={saveErrors}>
      <Dialog open size="small" title={`${name}がオフになっています`} busy={busy} onCancel={onCancel} description={description}
        footer={<DialogActions>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>やめる</Button>
          <Button variant="primary" busy={busy} widthReserve="idle" disabled={!canManage} lockedReason={lockedReason} onClick={() => void turnOn()}>{confirmLabel}</Button>
        </DialogActions>}>
        {error && <Notice tone="danger" role="alert">{error}</Notice>}
      </Dialog>
    </SaveErrorScope>
  )
}
