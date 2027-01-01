'use client'

import { useRef, useState } from 'react'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { styleApi } from '@/lib/api/helpers/styles'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { canManageRole } from '@/lib/staff-role'

export function RegisterRestaurantStore({ accountId, role, onCreated }: { accountId: string; role: string | null; onCreated: () => Promise<unknown> }) {
  const lockedReason = usePermissionLockReason(canManageRole(role), 'manager')
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const saveErrors = useSaveFormErrors()
  const [created, setCreated] = useState(false)
  async function register() {
    if (lockedReason || pending.current || !accountId || !canManageRole(role) || created) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const current = await styleApi.get(accountId)
      if (!current.success || current.data.style !== 'restaurant') throw new Error('店舗の使い方を確認できませんでした')
      const saved = await styleApi.save(accountId, { expectedVersion: current.data.version, style: 'restaurant' })
      if (!saved.success) throw new Error('店舗を登録できませんでした')
      setCreated(true)
      await onCreated()
    } catch (caught) {
      if (!saveErrors.capture(caught)) setError(describeApiFailure(caught, '店舗の登録'))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <SaveErrorScope errors={saveErrors}><ListState kind={error ? 'error' : 'empty'} title={created ? '店舗を登録しました' : error ? '店舗を登録できませんでした' : '店舗がまだ登録されていません'} description={created ? '店舗情報を読み直して予約を確認できます。' : error || '選択中のアカウントに店舗を登録すると、ここで予約を確認できます。'} action={created
    ? <Button busy={busy} onClick={() => void onCreated()}>店舗情報を読み直す</Button>
    : <Button busy={busy} disabled={!accountId || role === null} lockedReason={lockedReason ?? (canManageRole(role) ? undefined : '店舗の登録はオーナーまたは管理者に依頼してください。')} onClick={() => void register()}>店舗を登録する</Button>} /></SaveErrorScope>
}
