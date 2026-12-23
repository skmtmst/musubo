'use client'

import { useEffect, useState } from 'react'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { api, type BroadcastAssetKind, type BroadcastMessageAsset } from '@/lib/api'

export type CandidatesStatus = 'loading' | 'ready' | 'error'

/** 配れる候補から外れた素材の理由。 */
export function unavailableAssetReason(asset: BroadcastMessageAsset | undefined): string {
  if (asset?.couponStoppedAt) return '停止中です'
  if (asset?.status === 'draft') return '公開されていません'
  return '今は選べません'
}

type Props = {
  entityKind: 'broadcast_asset' | 'hq_broadcast_asset'
  accountId: string | null
  assetKind: BroadcastAssetKind
  /** 配れる候補（公開済み・止めていない物）。 */
  candidates: BroadcastMessageAsset[]
  /** 候補の読み込みの状態。渡し忘れると読み込み中と選べない物の区別が付かないので必須。 */
  candidatesStatus: CandidatesStatus
  value: string
  /** 保存していた名前。理由を確かめられない時に出す。 */
  fallbackName?: string
  'aria-label': string
  placeholder: string
  leadingOption?: { value: ''; label: string }
  clearable?: boolean
  size?: 'standard' | 'full'
  onChange: (asset: BroadcastMessageAsset | null) => void
}

/** 配信で送る素材（クーポンなど）を、配れる候補から選ぶ欄。 */
export function DeliverableAssetSelect({ entityKind, accountId, assetKind, candidates, candidatesStatus, value, fallbackName, placeholder, leadingOption, clearable, size = 'full', onChange, ...rest }: Props) {
  const label = rest['aria-label']
  const noun = assetKind === 'coupon' ? 'クーポン' : 'テンプレート'
  const options = candidates.filter((item) => item.kind === assetKind)
  const missing = candidatesStatus === 'ready' && Boolean(value) && !options.some((item) => item.id === value)
  const [lookup, setLookup] = useState<{ id: string; asset: BroadcastMessageAsset | undefined } | null>(null)
  useEffect(() => {
    if (!missing) return
    let alive = true
    api.broadcastMessageAssets.list({ ...(accountId ? { accountId } : {}), kind: assetKind })
      .then((res) => { if (alive) setLookup({ id: value, asset: res.success ? res.data.find((item) => item.id === value) : undefined }) })
      .catch(() => { if (alive) setLookup({ id: value, asset: undefined }) })
    return () => { alive = false }
  }, [missing, value, accountId, assetKind])
  const known = lookup?.id === value ? lookup.asset : undefined
  const reason = unavailableAssetReason(known)
  const missingName = known?.name ?? fallbackName ?? `選んでいた${noun}`
  const shownOptions = [
    ...(leadingOption ? [leadingOption] : []),
    ...options.map((item) => ({ ...entityOptionMetadata(item), value: item.id, label: item.name })),
    ...(missing ? [{ value, label: missingName, disabled: true, description: reason }] : []),
  ]
  const emptyPlaceholder = candidatesStatus === 'error' ? `${noun}を読み込めませんでした`
    : candidatesStatus === 'ready' && options.length === 0 ? `公開している${noun}がありません` : placeholder
  return <EntitySelect kind={entityKind} accountId={accountId} aria-label={label} size={size} clearable={clearable}
    placeholder={emptyPlaceholder} value={value} candidatesStatus={candidatesStatus} options={shownOptions}
    invalid={missing} error={missing ? `${missingName}は${reason}。選び直してください。` : undefined}
    onChange={(id) => onChange(options.find((item) => item.id === id) ?? null)} />
}
