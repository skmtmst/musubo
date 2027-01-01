'use client'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { readStaffIdentity, subscribeStaffIdentity, staffIdentityGeneration } from '@/lib/staff-identity-state'
import { countInterpolationTemplateCharacters, BASIC_FRIEND_FIELDS, HQ_COMMON_INTERPOLATIONS, hqCommonInterpolationToken, isPerRecipientInterpolation, type InterpolationCandidate, type InterpolationSurface } from '@line-crm/shared'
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
import { interpolationTokenSpecs } from './interpolation-candidates'
import { HqInsertRow, HQ_INSERT_CHIPS, insertHqToken } from './hq-message-inserts'

const COMMON_CANDIDATES: readonly InterpolationCandidate[] = HQ_COMMON_INTERPOLATIONS.map(item => ({
  ...item, id: `hq-common:${item.token}`, source: { kind: 'builtin', accountId: '' }, disabledReason: null, perRecipient: isPerRecipientInterpolation(item.token.slice(2, -2)),
}))
/** 店の定義を指す候補のうち、どの店でも同じに使える物は店に縛られない記法で入れる。別の店に対応が無いことでは止めない。 */
const asCommon = (candidate: InterpolationCandidate): InterpolationCandidate => {
  const token = hqCommonInterpolationToken(candidate.token)
  return token ? { ...candidate, token, disabledReason: candidate.disabledReason?.code === 'mapping_required' ? null : candidate.disabledReason } : candidate
}

/** お店が未選択なら、どの店でも同じに使える差し込みだけを出す。選んだ後は、その店の候補を足す。 */
export function HqInterpolationProvider({ children, targetAccountIds, surface, permissionKey = '', onChooseStore }: {
  /** お店を選ぶ欄が同じ画面に無い時、選ぶ所へ移る処理。 */
  onChooseStore?: () => void
  children: ReactNode; targetAccountIds: string[]; surface: Extract<InterpolationSurface, 'hq_broadcast' | 'hq_template' | 'hq_delivery'>; permissionKey?: string
}) {
  const identity = useSyncExternalStore(subscribeStaffIdentity, readStaffIdentity, () => null)
  const permission = useRef({ identity, revision: 0 })
  if (permission.current.identity !== identity) permission.current = { identity, revision: permission.current.revision + 1 }
  const ids = [...new Set(targetAccountIds.filter(id=>id.trim()))]
  const source = useRef<string | null>(null)
  if (source.current === null && ids.length) source.current = ids[0]
  const accountId = ids.length ? source.current : null
  const [chooser, setChooser] = useState<(() => void) | null>(null)
  const registerStoreChooser = useCallback((open: () => void) => { setChooser(() => open); return () => setChooser(current => current === open ? null : current) }, [])
  const store = useMessageInterpolation(accountId, surface, { targetAccountIds: ids, permissionKey: `${permissionKey}:${staffIdentityGeneration()}:${permission.current.revision}` })
  const storeCandidates = store.catalog.candidates
  const candidates = accountId ? storeCandidates.map(asCommon) : COMMON_CANDIDATES
  const interpolation: typeof store = {
    scopeKey: store.scopeKey,
    tokens: interpolationTokenSpecs([...candidates, ...storeCandidates.filter(item => !candidates.some(candidate => candidate.token === item.token))]),
    catalog: accountId ? { ...store.catalog, candidates } : { ...store.catalog, candidates, state: 'ready', capabilities: { dateOffset: true, daysUntil: true }, beforeStore: { onChooseStore: chooser ?? onChooseStore } },
  }
  return <HqInterpolationContext value={{ accountId, targetAccountIds: ids, surface, interpolation, storeCandidates, registerStoreChooser }}>{children}</HqInterpolationContext>
}

/** 実際に配る先と同じ選択値を使う。候補のためだけの別の店一覧を作らない。 */
export function HqInterpolationTargets({ accounts, value, onChange, disabled, failed, loading, onRetry }: {
  accounts: readonly { id: string; name: string }[]; value: string[]; onChange: (ids: string[]) => void
  disabled?: boolean; failed?: boolean; loading?: boolean; onRetry?: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const register = useHqInterpolation()?.registerStoreChooser
  const choosable = !disabled && !failed && !loading
  useEffect(() => choosable ? register?.(() => {
    box.current?.scrollIntoView?.({ block: 'center' })
    box.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.click()
  }) : undefined, [choosable, register])
  return <Card variant="form" gap="normal"><div ref={box}><Field label="配る先" help="お店を選ぶと、そのお店の友だち情報と共通情報も差し込めます。あとで配る先を変えたときは、差し込みの対応も確かめ直します。">
    <EntityPickerField label="配る先" multiple noun="お店" icon={Building2} title="配る先のお店を選ぶ" ariaLabel="差し込みを使う配布先" items={accounts.map(account => ({ id: account.id, name: account.name }))}
      value={value} onChange={onChange} disabled={disabled} unit="店" candidatesStatus={failed ? 'error' : loading ? 'loading' : 'ready'}
      state={failed ? <Notice tone="danger" action={onRetry ? <Button variant="text" size="inline" onClick={onRetry}>読み直す</Button> : undefined}>お店の一覧を読み込めませんでした。</Notice> : loading ? <p className="text-body" role="status">お店の一覧を読み込んでいます…</p> : undefined} />
  </Field></div></Card>
}

export function HqInterpolationInput(props: Omit<InterpolationInputProps, 'accountId' | 'surface' | 'interpolation'>) {
  const scope = useHqInterpolation()
  return <MessageBody><InterpolationInput {...props} countCharacters={props.countCharacters ?? (props.singleLine ? countInterpolationTemplateCharacters : undefined)} extraTokens={[...HQ_INSERT_CHIPS,...(props.extraTokens??[])]} tokenNames={{...props.tokenNames,fields:Object.fromEntries(BASIC_FRIEND_FIELDS.map(field=>[`fixed_${field.key}`,field.label]))}} accountId={scope?.accountId ?? null} surface={scope?.surface ?? 'hq_template'} interpolation={scope?.interpolation} /><HqInterpolationIssues value={props.value} /></MessageBody>
}

/** 統括の吹き出しと要約も同じ候補名の札を使う。 */
export function HqInterpolationComposer(props: MessageComposerProps) {
  const scope = useHqInterpolation()
  return <><MessageComposer {...props} extraTokens={[...HQ_INSERT_CHIPS, ...(props.extraTokens ?? []), ...(scope?.interpolation.tokens ?? [])]}
    inserts={(ref, value, change) => <HqInsertRow disabled={props.busy} count={value.length} onInsert={token => insertHqToken(ref, value, change, token)} />} />
    <HqInterpolationIssues value={props.bubbles.filter(item => item.type === 'text').map(item => String(item.content.text ?? '')).join('\n')} /></>
}
