'use client'

import { EntityPickerField } from '@/components/shared/entity-picker'
import ListState from '@/components/shared/list-state'
import MessagePhonePreview from '@/components/shared/message-phone-preview'
import Notice from '@/components/shared/notice'
import { lockReason } from '@/components/shared/permission-lock'
import type { TemplateExample } from './examples'

/** 見本の候補・一覧・窓は共通部品。確定するまでは入力も保存値も変えない。 */
export default function TemplateExamplePicker({ examples, error, allowed, onRetry, onChoose }: {
  examples: TemplateExample[] | null
  error: boolean
  allowed: boolean
  onRetry: () => void
  onChoose: (example: TemplateExample) => void
}) {
  return <EntityPickerField
    label="見本から作る"
    ariaLabel="見本を選ぶ"
    noun="見本"
    title="見本を選ぶ"
    value={null}
    items={(examples ?? []).map(example => ({
      id: example.id, name: example.name, content: example.body,
      category: example.source ?? 'common', categoryLabel: example.source === 'style' ? '店の業種' : '共通',
    }))}
    categories={[{ id: 'style', label: '店の業種' }, { id: 'common', label: '共通' }]}
    candidatesStatus={error ? 'error' : examples === null ? 'loading' : 'ready'}
    state={error ? <ListState kind="error" title="見本を読み込めませんでした" onRetry={onRetry} />
      : examples === null ? <ListState kind="loading" title="見本を読み込んでいます" />
      : examples.length === 0 ? <ListState kind="empty" title="見本はありません" /> : undefined}
    lockedReason={lockReason(allowed)}
    confirmLabel="この見本で作る"
    description="店の業種に合った見本、共通の見本の順に並んでいます。選んだ後も保存前に元に戻せます。"
    preview={item => {
      const example = examples?.find(example => example.id === item?.id)
      return example ? <>
        {example.preparation ? <Notice tone="info">{example.preparation}</Notice> : null}
        <MessagePhonePreview messageType="text" messageContent={example.body} />
      </> : null
    }}
    onChange={id => {
      const example = examples?.find(example => example.id === id)
      if (allowed && example) onChoose(example)
    }}
  />
}
