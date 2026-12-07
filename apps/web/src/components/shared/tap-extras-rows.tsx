'use client'
import { useEffect, useId, useState } from 'react'
import { Hash, Tag } from 'lucide-react'
import { tapExtrasError, type TapExtras } from '@line-crm/shared'
import ActionList, { type ActionChoice } from '@/components/shared/action-list'
import TagPickerField, { type TagPickerOption } from '@/components/shared/tag-picker-field'
import { FieldError } from '@/components/shared/form-controls'

/*
 * ★V8 リサーチの選択肢が選ばれたら行うこと（絵 「行うことを足す」）。
 * 保存の形は今までどおり TapExtras（タグを付ける）。保存済みのスコアは読むだけで出し、外す操作だけ残す。
 */
type Kind = 'tag' | 'score'
type Item = { id: Kind }

const hasSavedScore = (score: number | null | undefined): score is number => typeof score === 'number' && score !== 0
const formatSavedScore = (score: number) => `${score > 0 ? '+' : ''}${score} 点`

export default function ChoiceExtrasRows({ name, value, onChange, tags, accountId, error: serverError }: {
  name: string
  value?: TapExtras
  onChange: (next: TapExtras) => void
  tags: readonly TagPickerOption[]
  accountId?: string | null
  error?: string | null
}) {
  const fieldId = useId()
  // 足したばかりで中身が空のタグ行も残すため、タグ行の表示状態は手元で持つ。
  const [tagRowOpen, setTagRowOpen] = useState(() => Boolean(value?.tagIds?.length))
  useEffect(() => { if (value?.tagIds?.length) setTagRowOpen(true) }, [value?.tagIds?.length])
  const savedScore = hasSavedScore(value?.scoreChange) ? value.scoreChange : null
  const items: Item[] = [
    ...(tagRowOpen ? [{ id: 'tag' as const }] : []),
    ...(savedScore !== null ? [{ id: 'score' as const }] : []),
  ]
  const error = tapExtrasError(value) ?? serverError
  const tagNames = (value?.tagIds ?? []).map((id) => tags.find((tag) => tag.id === id)?.name).filter(Boolean).join('・')
  const choices: ActionChoice<Item>[] = [
    { id: 'tag', label: 'タグを付ける', icon: Tag, make: () => ({ id: 'tag' }), disabled: tagRowOpen, disabledReason: 'タグを付ける行はもうあります' },
  ]
  const setList = (next: Item[]) => {
    const nextHasTag = next.some((item) => item.id === 'tag')
    const nextHasScore = next.some((item) => item.id === 'score')
    setTagRowOpen(nextHasTag)
    const removedTag = !nextHasTag && Boolean(value?.tagIds?.length)
    const removedScore = !nextHasScore && savedScore !== null
    if (removedTag || removedScore) {
      onChange({
        ...value,
        tagIds: removedTag ? [] : (value?.tagIds ?? []),
        scoreChange: removedScore ? null : (value?.scoreChange ?? null),
      })
    }
  }
  return <div role="group" aria-label={`${name}の押されたときにあわせて行うこと`}>
    <ActionList<Item>
      value={items}
      onChange={setList}
      choices={choices}
      reorderable={false}
      idOf={(item) => item.id}
      kindOf={(item) => (item.id === 'tag' ? 'タグを付ける' : '保存済みのスコア')}
      iconOf={(item) => (item.id === 'tag' ? Tag : Hash)}
      isEditable={(item) => item.id !== 'score'}
      directRemoveLabel={(item) => (item.id === 'score' ? '外す' : undefined)}
      removeAriaLabel={(item) => (item.id === 'score' ? `${name}の保存済みスコアを外す` : undefined)}
      titleOf={(item) => item.id === 'tag'
        ? (tagNames ? `押した人に「${tagNames}」` : 'タグを選んでください')
        : `${formatSavedScore(savedScore ?? 0)}（新しく足せません）`}
      renderEditor={(item) => item.id === 'tag'
        ? <TagPickerField label={`${name}の付けるタグ`} value={value?.tagIds ?? []} options={tags.length ? tags : undefined} accountId={accountId} invalid={Boolean(error)} describedBy={error ? `${fieldId}-error` : undefined} onChange={(tagIds) => onChange({ ...value, tagIds })} />
        : null}
    />
    <FieldError id={`${fieldId}-error`}>{error}</FieldError>
  </div>
}
