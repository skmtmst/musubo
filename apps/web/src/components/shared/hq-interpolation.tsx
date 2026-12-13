'use client'
import { useRef, useSyncExternalStore, type ReactNode } from 'react'
import { readStaffIdentity, subscribeStaffIdentity, staffIdentityGeneration } from '@/lib/staff-identity-state'
import { countInterpolationTemplateCharacters, BASIC_FRIEND_FIELDS, type InterpolationSurface } from '@line-crm/shared'
import { Building2 } from 'lucide-react'
import { Field } from './form-controls'
import { EntityPickerField } from './entity-picker'
import Notice from './notice'
import Button from './button'
import Card from './card'
import { HqInterpolationIssues } from './hq-interpolation-issues'
import InterpolationInput, { useMessageInterpolation, type InterpolationInputProps } from './interpolation-input'
import { MessageBody } from './message-insert-row'
import { HqInterpolationContext, useHqInterpolation } from './hq-interpolation-context'
import MessageComposer, { type MessageComposerProps } from './message-composer'
import { HqInsertRow, HQ_INSERT_CHIPS, insertHqToken } from './hq-message-inserts'

export function HqInterpolationProvider({ children, targetAccountIds, surface, permissionKey = '' }: {
  children: ReactNode; targetAccountIds: string[]; surface: Extract<InterpolationSurface, 'hq_broadcast' | 'hq_template' | 'hq_delivery'>; permissionKey?: string
}) {
  const identity = useSyncExternalStore(subscribeStaffIdentity, readStaffIdentity, () => null)
  const permission = useRef({ identity, revision: 0 })
  if (permission.current.identity !== identity) permission.current = { identity, revision: permission.current.revision + 1 }
  const ids = [...new Set(targetAccountIds.filter(id=>id.trim()))]
  const source = useRef<string | null>(null)
  if (source.current === null && ids.length) source.current = ids[0]
  const accountId = ids.length ? source.current : null
  const interpolation = useMessageInterpolation(accountId, surface, { targetAccountIds: ids, permissionKey: `${permissionKey}:${staffIdentityGeneration()}:${permission.current.revision}` })
  return <HqInterpolationContext value={{ accountId, targetAccountIds: ids, surface, interpolation }}>{children}</HqInterpolationContext>
}

/** 実際に配る先と同じ選択値を使う。候補のためだけの別の店一覧を作らない。 */
export function HqInterpolationTargets({ accounts, value, onChange, disabled, failed, loading, onRetry }: {
  accounts: readonly { id: string; name: string }[]; value: string[]; onChange: (ids: string[]) => void
  disabled?: boolean; failed?: boolean; loading?: boolean; onRetry?: () => void
}) {
  return <Card variant="form" gap="normal"><Field label="配る先" help="選んだお店で使える差し込みを表示します。あとで配る先を変えたときは、差し込みの対応も確かめ直します。">
    <EntityPickerField label="配る先" multiple noun="お店" icon={Building2} title="配る先のお店を選ぶ" ariaLabel="差し込みを使う配布先" items={accounts.map(account => ({ id: account.id, name: account.name }))}
      value={value} onChange={onChange} disabled={disabled} unit="店" candidatesStatus={failed ? 'error' : loading ? 'loading' : 'ready'}
      state={failed ? <Notice tone="danger" action={onRetry ? <Button variant="text" size="inline" onClick={onRetry}>読み直す</Button> : undefined}>お店の一覧を読み込めませんでした。</Notice> : loading ? <p className="text-body" role="status">お店の一覧を読み込んでいます…</p> : undefined} />
  </Field></Card>
}

export function HqInterpolationInput(props: Omit<InterpolationInputProps, 'accountId' | 'surface' | 'interpolation'>) {
  const scope = useHqInterpolation()
  const reason = props.lockedReason ?? (!scope?.accountId ? '配る先のお店を選んでから差し込みを選んでください。' : undefined)
  return <MessageBody><InterpolationInput {...props} countCharacters={props.countCharacters ?? (props.singleLine ? countInterpolationTemplateCharacters : undefined)} extraTokens={[...HQ_INSERT_CHIPS,...(props.extraTokens??[])]} tokenNames={{...props.tokenNames,fields:Object.fromEntries(BASIC_FRIEND_FIELDS.map(field=>[`fixed_${field.key}`,field.label]))}} accountId={scope?.accountId ?? null} surface={scope?.surface ?? 'hq_template'} interpolation={scope?.interpolation} lockedReason={reason} /><HqInterpolationIssues value={props.value} /></MessageBody>
}

/** 統括の吹き出しと要約も同じ候補名の札を使う。 */
export function HqInterpolationComposer(props: MessageComposerProps) {
  const scope = useHqInterpolation()
  return <><MessageComposer {...props} extraTokens={[...HQ_INSERT_CHIPS, ...(props.extraTokens ?? []), ...(scope?.interpolation.tokens ?? [])]}
    inserts={(ref, value, change) => <HqInsertRow disabled={props.busy} count={value.length} onInsert={token => insertHqToken(ref, value, change, token)} />} />
    <HqInterpolationIssues value={props.bubbles.filter(item => item.type === 'text').map(item => String(item.content.text ?? '')).join('\n')} /></>
}
