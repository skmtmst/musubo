"use client"

import { Hash, Tag } from 'lucide-react'
import ActionList from './action-list'
import { EntityKindPickerField } from './entity-picker-sources'

type Effect = { kind: 'tag'; ids?: string[] } | { kind: 'score'; score: number }
const hasSavedScore = (score: number | null | undefined): score is number => typeof score === 'number' && score !== 0
const formatSavedScore = (score: number) => `${score > 0 ? '+' : ''}${score} 点`

/** 既存のタグの保存値に戻す。保存済みのスコアは読むだけで出し、外す操作だけ残す。 */
export default function TapSideEffects({ tags, tagsStatus, onRetryTags, tagIds, score, onChange }: {
  tags: { id: string; name: string; groupId?: string | null }[]; tagIds: string[]; score?: number | null; onChange: (next: { tagIds: string[]; scoreChange: number | null }) => void
  /** タグの候補の読み込みの状態。読み終えて無い時だけ「今は選べません」と出す。 */
  tagsStatus?: 'loading' | 'ready' | 'error' | 'forbidden'
  onRetryTags?: () => void
}) {
  const missingTagName = tagsStatus === 'loading' ? '読み込み中…' : tagsStatus === 'error' ? 'タグを読み込めませんでした' : tagsStatus === 'forbidden' ? '見る権限のないタグ' : tagsStatus === 'ready' ? '今は選べないタグ' : '設定済みのタグ'
  const value: Effect[] = [
    ...(tagIds.length ? [{ kind: 'tag' as const, ids: tagIds }] : []),
    ...(hasSavedScore(score) ? [{ kind: 'score' as const, score }] : []),
  ]
  return <ActionList<Effect> value={value} idOf={item => item.kind} reorderable={false}
    iconOf={item => item.kind === 'tag' ? Tag : Hash}
    titleOf={item => item.kind === 'tag'
      ? (item.ids ?? []).map(id => tags.find(tag => tag.id === id)?.name ?? missingTagName).join('・')
      : `${formatSavedScore(item.score)}（新しく足せません）`}
    kindOf={item => item.kind === 'tag' ? 'タグを付ける' : '保存済みのスコア'}
    isEditable={item => item.kind !== 'score'}
    directRemoveLabel={item => item.kind === 'score' ? '外す' : undefined}
    removeAriaLabel={item => item.kind === 'score' ? '保存済みスコアを外す' : undefined}
    onChange={next => onChange({
      tagIds: next.find(item => item.kind === 'tag')?.ids ?? [],
      scoreChange: next.find(item => item.kind === 'score')?.score ?? null,
    })}
    choices={
      !tagIds.length ? [{ id: 'tag', label: 'タグを付ける', icon: Tag, make: (): Effect => ({ kind: 'tag', ids: [] }), picker: { title: 'タグを選ぶ', kind: 'tag' as const, items: tags, multiple: true, apply: (item: Effect, ids: string[]) => ({ ...item, ids }) } }] : []
    }
    renderEditor={(item, update) => item.kind === 'tag'
      ? <EntityKindPickerField kind="tag" label="タグを付ける" options={tags} candidatesStatus={tagsStatus} onRetryCandidates={onRetryTags} multiple value={item.ids ?? []} onChange={ids => update({ ...item, ids })} />
      : null} />
}
