'use client'

import { useRef, type ReactNode, type Ref } from 'react'
import type { InterpolationCandidatesRequest, InterpolationSurface, InterpolationMedia } from '@line-crm/shared'
import { api } from '@/lib/api'
import InsertTextField, { type InsertTextFieldHandle, type InsertTextFieldProps } from './insert-text-field'
import InterpolationPicker from './interpolation-picker'
import { SingleLineInsertBody } from './message-insert-row'
import { interpolationScopeKey, interpolationTokenSpecs } from './interpolation-candidates'
import { useInterpolationCandidates, type InterpolationCandidateLoader } from './use-interpolation-candidates'
import { isImeComposing } from './ime'
import { notifyToast } from './toast'
import { lockReason } from './permission-lock'

const loadCandidates: InterpolationCandidateLoader = async (request, signal) => {
  const response = await api.interpolation.candidates(request, { signal, suppressFeatureDisabledEvent: true })
  if (!response.success) throw new Error('candidates_unavailable')
  return response.data
}

export function useMessageInterpolation(accountId: string | null, surface: InterpolationSurface, options: {
  media?: InterpolationMedia; targetAccountIds?: string[]; permissionKey?: string
} = {}) {
  const request: InterpolationCandidatesRequest | null = accountId ? { accountId, surface, media: options.media ?? 'line', targetAccountIds: options.targetAccountIds } : null
  const catalog = useInterpolationCandidates(request, loadCandidates, options.permissionKey)
  return { catalog, scopeKey: `${request ? interpolationScopeKey(request) : ''}:${options.permissionKey ?? ''}`, tokens: interpolationTokenSpecs(catalog.candidates) }
}

type InputHandle = InsertTextFieldHandle | HTMLTextAreaElement
export interface InterpolationInputProps extends InsertTextFieldProps {
  accountId: string | null
  surface: InterpolationSurface
  media?: InterpolationMedia
  targetAccountIds?: string[]
  permissionKey?: string
  lockedReason?: string
  canChangeNow?: () => boolean
  count?: ReactNode
  ref?: Ref<InputHandle | null>
  interpolation?: ReturnType<typeof useMessageInterpolation>
  controls?: ReactNode
  singleLine?: boolean
  /** 通常の編集は保存前検査で知らせ、差し込みだけ上限を守る場合。 */
  insertionMaxLength?: number
}

/** 本文の枠は呼出し元のMessageBodyを使う。保存値・入力欄・文字数は既存のまま。 */
export default function InterpolationInput({ accountId, surface, media, targetAccountIds, permissionKey = '', lockedReason, canChangeNow, count, ref: externalRef, extraTokens, interpolation: supplied, controls, singleLine = false, insertionMaxLength, ...props }: InterpolationInputProps) {
  const local = useMessageInterpolation(supplied ? null : accountId, surface, { media, targetAccountIds, permissionKey: `${permissionKey}:${lockedReason ?? ''}` })
  const interpolation = supplied ?? local
  const target = useRef<InputHandle | null>(null)
  const latest = useRef({ props, insertionMaxLength, accountId, canChangeNow, lockedReason, scopeKey: interpolation.scopeKey })
  latest.current = { props, insertionMaxLength, accountId, canChangeNow, lockedReason, scopeKey: interpolation.scopeKey }
  const canInsert = () => !latest.current.props.disabled && !latest.current.props.readOnly && !latest.current.lockedReason && latest.current.canChangeNow?.() !== false
  const insert = (token: string) => {
    if (!canInsert()) return
    const field = target.current
    const value = latest.current.props.value
    const start = field?.selectionStart ?? value.length
    const end = field?.selectionEnd ?? start
    const next = value.slice(0, start) + token + value.slice(end)
    const limit = latest.current.insertionMaxLength ?? latest.current.props.maxLength
    if (limit !== undefined && (latest.current.props.countCharacters?.(next) ?? next.length) > limit) {
      notifyToast('差し込むと文字数の上限を超えます。本文を短くしてから選んでください。', { tone: 'error' })
      return
    }
    latest.current.props.onValueChange(next)
    const scope = interpolation.scopeKey
    requestAnimationFrame(() => {
      if (!canInsert() || latest.current.scopeKey !== scope || target.current !== field) return
      target.current?.focus()
      target.current?.setSelectionRange(start + token.length, start + token.length)
    })
  }
  const content = <>
    <InsertTextField {...props} normalizePastedText={singleLine ? value => value.replace(/[\r\n]+/g, ' ') : props.normalizePastedText} aria-required={props['aria-required'] ?? (props.required || undefined)} aria-multiline={!singleLine} onValueChange={value => props.onValueChange(singleLine ? value.replace(/[\r\n]+/g, ' ') : value)} onKeyDown={event => {
      if (singleLine && event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); return }
      props.onKeyDown?.(event)
    }} extraTokens={[...(extraTokens ?? []), ...interpolation.tokens]} ref={field => {
      target.current = field
      if (typeof externalRef === 'function') externalRef(field)
      else if (externalRef) externalRef.current = field
    }} />
    {controls !== undefined ? controls : <InterpolationPicker catalog={interpolation.catalog} scopeKey={interpolation.scopeKey} count={count} onInsert={insert} triggerVariant={singleLine ? 'inline' : 'footer'}
      disabled={props.disabled || props.readOnly} lockedReason={lockedReason ?? (props.readOnly ? lockReason(false) : undefined)} canChangeNow={canChangeNow} />}
  </>
  return singleLine && controls === undefined ? <SingleLineInsertBody>{content}</SingleLineInsertBody> : content
}
