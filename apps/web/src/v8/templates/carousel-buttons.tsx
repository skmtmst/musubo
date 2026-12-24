'use client'
import { countInterpolationTemplateCharacters } from '@line-crm/shared'


import { Fragment, useState } from 'react'
import { Zap } from 'lucide-react'
import { CardHeader } from '@/components/shared/card'
import { Field, FieldError } from '@/components/shared/form-controls'
import { useHqInterpolation } from '@/components/shared/hq-interpolation-context'
import InterpolationInput, { type useMessageInterpolation } from '@/components/shared/interpolation-input'
import { MessageBody } from '@/components/shared/message-insert-row'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { SettingsFormRow } from '@/components/shared/settings-form-card'
import Button from '@/components/shared/button'
import { EntityPickerSummary } from '@/components/shared/entity-picker'
import InlineSettings from '@/components/shared/inline-settings'
import TapActionField, { type TapActionExtraKind } from '@/components/shared/tap-action-field'
import { type TapActionSources } from '../../components/shared/tap-action-source-types'
import InlineActionList, { type useActionOptions } from '@/components/auto-replies/inline-action-list'
import type { useFormErrors } from '@/lib/use-form-errors'
import { isTapActionKind } from '@/lib/tap-actions'
import { MESSAGE_TEXT_MAX, type Panel, type ChoiceKind } from './carousel-core'
import { inlineActionsText } from './carousel-button-options'

export default function CarouselButtons({ interpolation, actions, selectedIndex, fields, hqHost, host, folderAccountId, liffId, sources, actionOptions, onChange, kindOptions, extraKinds }: {
  kindOptions: (current: ChoiceKind) => ChoiceKind[]
  extraKinds: readonly TapActionExtraKind[]
  interpolation?: ReturnType<typeof useMessageInterpolation>
  actions: Panel['actions']
  selectedIndex: number
  fields: ReturnType<typeof useFormErrors>
  hqHost: boolean
  host: boolean
  folderAccountId: string | null
  liffId: string | null
  sources: TapActionSources
  actionOptions: ReturnType<typeof useActionOptions>
  onChange: (actions: Panel['actions']) => void
}) {
  const hq = useHqInterpolation()
  const [editing, setEditing] = useState<number | null>(null)
  return <>{actions.map((action, ai) => {
    const setAction = (patch: Partial<typeof action>) => onChange(actions.map((item, index) => index === ai ? { ...item, ...patch } : item))
    const label = <Field label="ボタンの文字" required><MessageBody><SaveErrorField names={[`actions.${ai}.label`, 'label', 'action.label']}>
      <InterpolationInput countCharacters={countInterpolationTemplateCharacters} maxLength={20} singleLine interpolation={interpolation} accountId={hqHost ? hq?.accountId ?? null : folderAccountId} surface={hq?.surface ?? "template"} rows={1} lockedReason={hqHost && !hq?.accountId ? '配る先のお店を選んでから差し込みを選んでください。' : undefined} required value={action.label} placeholder="ボタンの文字" aria-label={`カード${selectedIndex + 1}のボタン${ai + 1}の文字`} onValueChange={label => setAction({ label })} />
    </SaveErrorField></MessageBody></Field>
    const editActions = () => <InlineActionList actions={action.actions} {...actionOptions} onChange={next => setAction({ actions: next })} />
    const tap = <Field label="押したときの動き" required><SaveErrorField names={['action']}><TapActionField
      name={`カード${selectedIndex + 1}のボタン${ai + 1}`} kindLabel={`カード${selectedIndex + 1}のボタン${ai + 1}の動き`}
      allowExtras accountId={hqHost ? null : folderAccountId} extrasError={fields.error(`card-${selectedIndex}-button-${ai}`)}
      value={{ kind: action.kind, uri: action.uri, text: action.text, refId: action.formId, tapExtras: action.tapExtras }}
      onChange={patch => setAction({
        ...(patch.kind !== undefined ? { kind: patch.kind as ChoiceKind } : {}),
        ...(patch.uri !== undefined ? { uri: patch.uri } : {}),
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.refId !== undefined ? { formId: patch.refId } : {}),
        ...(patch.tapExtras !== undefined ? { tapExtras: patch.tapExtras } : {}),
      })}
      kinds={kindOptions(action.kind).filter(isTapActionKind)} extraKinds={extraKinds}
      renderBody={kind => kind !== 'action' ? undefined : host ? editActions() : <EntityPickerSummary label="動き" noun="処理" icon={Zap}
        name={inlineActionsText(action.actions, actionOptions.tags)} ariaLabel={`カード${selectedIndex + 1}のボタン${ai + 1}の動きを変更する`} onOpen={() => setEditing(editing === ai ? null : ai)} />}
      scope={hqHost ? 'hq' : 'shop'} hasLiff={Boolean(liffId)}
      liffSettingsHref={folderAccountId ? `/accounts/detail?id=${encodeURIComponent(folderAccountId)}` : '/accounts'} sources={sources}
      textMax={MESSAGE_TEXT_MAX}
    /></SaveErrorField></Field>
    return <Fragment key={ai}>
      <CardHeader size="stacked" headingLevel={3} title={`ボタン ${ai + 1}`} />
      <div {...fields.bind(`card-${selectedIndex}-button-${ai}`)} aria-describedby={fields.invalid(`card-${selectedIndex}-button-${ai}`) ? `cr-button-${ai}-error` : undefined}>
        <SettingsFormRow layout="columns">{label}{tap}</SettingsFormRow>
      </div>
      <FieldError id={`cr-button-${ai}-error`}>{fields.error(`card-${selectedIndex}-button-${ai}`)}</FieldError>
      {actions.length > 1 ? <div><Button variant="text" textTone="danger" aria-label={`カード${selectedIndex + 1}のボタン${ai + 1}を外す`} onClick={() => { setEditing(null); onChange(actions.filter((_, index) => index !== ai)) }}>このボタンを削除する</Button></div> : null}
      {host ? null : <InlineSettings flow="column" open={editing === ai && action.kind === 'action'} title={`ボタン${ai + 1}の動き`} onClose={() => setEditing(null)}>{editing === ai && action.kind === 'action' ? editActions() : null}</InlineSettings>}
    </Fragment>
  })}</>
}
