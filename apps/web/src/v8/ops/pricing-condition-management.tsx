'use client'

import { useCallback, useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import type { MusuboConditionDefinition } from '@line-crm/shared'
import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared'
import ListState from '@/components/shared/list-state'
import { notifyToast } from '@/components/shared/toast'
import Button from '@/components/shared/button'
import { api } from '@/lib/api'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import type { StoredMusuboPricingCondition } from '@/lib/api/features/pricing-conditions'
import ApplicationTabs from './application-tabs'
import BillingConditionEditor from './billing-condition-editor'
import { ListPageSection } from '@/components/templates'
import { OpsListPage } from './list-page'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'

const NEW_ID = 'new-condition'
const newCondition = (): MusuboConditionDefinition => ({
  id: NEW_ID, version: 1, internalName: '', status: 'active',
  trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0,
  discountEndsOn: null, approvalUseUntil: null, allowedCompanyName: null,
  schedule: { ...DEFAULT_MUSUBO_PRICE_SCHEDULE },
})

function latestVersions(conditions: StoredMusuboPricingCondition[]): StoredMusuboPricingCondition[] {
  const seen = new Set<string>()
  return conditions.filter((condition) => {
    if (seen.has(condition.conditionKey)) return false
    seen.add(condition.conditionKey)
    return true
  })
}

export default function PricingConditionManagement() {
  const [conditions, setConditions] = useState<(MusuboConditionDefinition & { conditionKey?: string })[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [editorVersion, setEditorVersion] = useState(0)
  const [selectedId, setSelectedId] = useState('')
  const [saving, setSaving] = useState(false)
  const access = useOpsReadOnlyState()
  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined

  const refresh = useCallback(async (conditionKey?: string) => {
    try {
      const result = await api.pricingConditions.list()
      if (!result.success) throw new Error(result.error)
      const latest = latestVersions(result.data)
      setConditions(latest)
      setSelectedId((latest.find((item) => item.conditionKey === conditionKey) ?? latest[0])?.id ?? '')
      setEditorVersion((value) => value + 1)
      setError(false)
    } catch { setError(true) }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const save = async (definition: MusuboConditionDefinition) => {
    setSaving(true)
    try {
      const before = conditions.find((item) => item.id === definition.id)
      const result = definition.id === NEW_ID
        ? await api.pricingConditions.create(definition)
        : await api.pricingConditions.revise(definition.id, definition)
      if (!result.success) throw new Error(result.error)
      await refresh(result.data.conditionKey)
      const name = `「${definition.internalName}」`
      notifyToast(definition.id === NEW_ID ? `${name}を登録しました。`
        : before?.status === definition.status ? `${name}の変更を保存しました。`
          : definition.status === 'active' ? `${name}を有効にしました。` : `${name}を停止しました。`, { fullMessage: true })
    } finally { setSaving(false) }
  }

  const startNew = () => requestUnsavedAction(() => {
    setConditions((current) => [newCondition(), ...current])
    setSelectedId(NEW_ID)
    setEditorVersion((value) => value + 1)
  })
  const creating = conditions.some((item) => item.id === NEW_ID)

  return <OpsListPage title="申込アカウント" help="申込を承認する時に選ぶ、料金と無料期間の条件を決めます。" tabs={<ApplicationTabs current="conditions" />}
    actions={!loading && !error ? <Button variant="primary" lockedReason={lock} disabled={access === 'unknown' || saving || creating} onClick={startNew}><Plus aria-hidden="true" />新しい条件</Button> : undefined}>
    {loading ? <ListState kind="loading" title="利用条件を読み込んでいます" />
      : error ? <ListState kind="error" title="利用条件を表示できませんでした" onRetry={() => void refresh()} />
        : <ListPageSection><BillingConditionEditor key={editorVersion} conditions={conditions} initialId={selectedId} lockedReason={lock} canWrite={access === 'writer'} onSave={save}
          onReload={(conditionKey) => void refresh(conditionKey)}
          onDiscardNew={() => setConditions((current) => current.filter((item) => item.id !== NEW_ID))} /></ListPageSection>}
  </OpsListPage>
}
