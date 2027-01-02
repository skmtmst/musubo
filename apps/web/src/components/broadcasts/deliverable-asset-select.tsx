'use client'

import { useEffect, useState } from 'react'
import { couponDate, couponPayloadError } from '@line-crm/shared'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { api, type BroadcastAssetKind, type BroadcastMessageAsset } from '@/lib/api'

export type CandidatesStatus = 'loading' | 'ready' | 'error'

/** 今その店のお客さまへ渡せるクーポンだけを残す。未公開・停止中・期限外・ほかの店は候補にしない。 */
export function deliverableCoupons(items: BroadcastMessageAsset[], accountId: string, now = Date.now()): BroadcastMessageAsset[] {
  return items.filter((item) => {
    const payload = item.publishedPayload ?? item.payload
    return item.lineAccountId === accountId && !item.couponStoppedAt && (item.publishedVersion ?? 0) > 0
      && !couponPayloadError(payload) && now >= couponDate(payload.startsAt as string) && now < couponDate(payload.endsAt as string)
  })
}

/** 配れる候補から外れた素材の理由。 */
export function unavailableAssetReason(asset: BroadcastMessageAsset | undefined, now = Date.now()): string {
  if (!asset) return '今は選べません'
  if (asset.couponStoppedAt) return '停止中です'
  if (asset.status === 'draft' || asset.publishedVersion === 0) return '公開されていません'
  const payload = asset.publishedPayload ?? asset.payload
  if (now >= couponDate(String(payload.endsAt ?? ''))) return '使える期間が終わっています'
  if (now < couponDate(String(payload.startsAt ?? ''))) return 'まだ使える期間の前です'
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
  /** 候補から外れた物も含めて読んである時に渡す（理由を読み直さない）。 */
  allAssets?: BroadcastMessageAsset[]
  value: string
  /** 保存していた名前。理由を確かめられない時に出す。 */
  fallbackName?: string
  /** 候補の行の補足。 */
  describe?: (asset: BroadcastMessageAsset) => string | undefined
  'aria-label': string
  placeholder: string
  leadingOption?: { value: ''; label: string }
  clearable?: boolean
  size?: 'standard' | 'full'
  id?: string
  disabled?: boolean
  lockedReason?: string
  onChange: (asset: BroadcastMessageAsset | null) => void
}

/** 配信で送る素材（クーポンなど）を、配れる候補から選ぶ欄。 */
export function DeliverableAssetSelect({ entityKind, accountId, assetKind, candidates, candidatesStatus, allAssets, value, fallbackName, describe, placeholder, leadingOption, clearable, size = 'full', id, disabled, lockedReason, onChange, ...rest }: Props) {
  const label = rest['aria-label']
  const noun = assetKind === 'coupon' ? 'クーポン' : 'テンプレート'
  const options = candidates.filter((item) => item.kind === assetKind)
  const missing = candidatesStatus === 'ready' && Boolean(value) && !options.some((item) => item.id === value)
  const [lookup, setLookup] = useState<{ id: string; asset: BroadcastMessageAsset | undefined } | null>(null)
  useEffect(() => {
    if (!missing || allAssets) return
    let alive = true
    api.broadcastMessageAssets.list({ ...(accountId ? { accountId } : {}), kind: assetKind })
      .then((res) => { if (alive) setLookup({ id: value, asset: res.success ? res.data.find((item) => item.id === value) : undefined }) })
      .catch(() => { if (alive) setLookup({ id: value, asset: undefined }) })
    return () => { alive = false }
  }, [missing, value, accountId, assetKind, allAssets])
  const known = allAssets ? allAssets.find((item) => item.id === value) : lookup?.id === value ? lookup.asset : undefined
  const reason = unavailableAssetReason(known)
  const missingName = known?.name ?? fallbackName ?? `選んでいた${noun}`
  const shownOptions = [
    ...(leadingOption ? [leadingOption] : []),
    ...options.map((item) => ({ ...entityOptionMetadata(item), value: item.id, label: item.name, description: describe?.(item) })),
    ...(missing ? [{ value, label: missingName, disabled: true, description: reason }] : []),
  ]
  const emptyPlaceholder = candidatesStatus === 'error' ? `${noun}を読み込めませんでした`
    : candidatesStatus === 'ready' && options.length === 0 ? `公開している${noun}がありません` : placeholder
  return <EntitySelect kind={entityKind} accountId={accountId} aria-label={label} noun={noun} size={size} clearable={clearable} id={id} disabled={disabled} lockedReason={lockedReason}
    placeholder={emptyPlaceholder} value={value} candidatesStatus={candidatesStatus} options={shownOptions}
    invalid={missing} error={missing ? `${missingName}は${reason}。選び直してください。` : undefined}
    onChange={(next) => onChange(options.find((item) => item.id === next) ?? null)} />
}
