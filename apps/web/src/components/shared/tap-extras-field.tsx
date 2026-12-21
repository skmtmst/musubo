'use client'
import { useId, useState, useEffect } from 'react'
import { Plus, X } from 'lucide-react'
import { tapExtrasError, type TapExtras } from '@line-crm/shared'
import Button from './button'
import TagPickerField, { type TagPickerOption } from './tag-picker-field'
import { FieldError } from './form-controls'
import styles from './tap-extras-field.module.css'

const hasSavedScore = (score: number | null | undefined): score is number => typeof score === 'number' && score !== 0
const formatSavedScore = (score: number) => `${score > 0 ? '+' : ''}${score} 点`

/** 閉じた形→タグの欄→選択済みの札。保存済みのスコアは読むだけで出し、外す操作だけ残す。 */
export default function TapExtrasField({ name, value, onChange, accountId, tags, readOnly = false, unavailable, error: serverError, addButtonVariant = 'text', actionLabel }: {
  name: string; value?: TapExtras; onChange: (value: TapExtras) => void; accountId?: string | null
  tags?: readonly TagPickerOption[]; readOnly?: boolean; unavailable?: string; error?: string | null; addButtonVariant?: 'text' | 'secondary'; actionLabel?: string
}) {
  const fieldId = useId()
  const hasTags = Boolean(value?.tagIds?.length)
  const savedScore = hasSavedScore(value?.scoreChange) ? value.scoreChange : null
  const hasAny = hasTags || savedScore !== null
  const [expanded, setExpanded] = useState(hasAny)
  useEffect(() => { if (hasAny) setExpanded(true) }, [hasAny])
  const error = tapExtrasError(value) ?? serverError
  if (readOnly) {
    if (!hasAny) return null
    return <div className={styles.root}>
      {hasTags ? <TagPickerField label={`${name}の付けるタグ`} value={value?.tagIds ?? []} options={tags} accountId={accountId} onChange={() => {}} readOnly /> : null}
      {savedScore !== null ? <div className={styles.row} data-legacy-score=""><span className={styles.label}>保存済みのスコア</span><span className={styles.readonlyValue}>{formatSavedScore(savedScore)}（新しく足せません）</span></div> : null}
    </div>
  }
  if (unavailable) return <div className={styles.root}>
    <p className={styles.note}>{unavailable}</p>
    {savedScore !== null ? <p className={styles.note} data-legacy-score="">保存済みのスコア：{formatSavedScore(savedScore)}（新しく足せません）</p> : null}
    {hasAny ? <Button variant="text" onClick={() => onChange({ tagIds: [], scoreChange: null })}><X size={16} />追加処理を外す</Button> : null}
  </div>
  if (!expanded) return <Button variant={addButtonVariant} onClick={() => setExpanded(true)}><Plus size={16} />{actionLabel === undefined ? '押されたときにあわせて行うことを足す' : `${actionLabel}を足す`}</Button>
  return <div className={styles.root} role="group" aria-label={`${name}の${actionLabel ?? '押されたときにあわせて行うこと'}`}>
    <div className={styles.head}><span>{actionLabel ?? '押されたときに、あわせて行うこと'}</span><Button variant="text" size="compact" aria-label={`${name}の追加処理を外す`} onClick={() => { onChange({ tagIds: [], scoreChange: null }); setExpanded(false) }}><X size={16} />外す</Button></div>
    <div className={styles.row}><span className={styles.label}>タグを付ける</span><TagPickerField label={`${name}の付けるタグ`} value={value?.tagIds ?? []} options={tags} accountId={accountId} invalid={Boolean(error)} describedBy={error ? `${fieldId}-error` : undefined} onChange={tagIds => onChange({ ...value, tagIds })} /></div>
    {savedScore !== null ? (
      <div className={styles.row} data-legacy-score="">
        <span className={styles.label}>保存済みのスコア</span>
        <span className={styles.readonlyValue}>{formatSavedScore(savedScore)}（新しく足せません）</span>
        <Button variant="text" size="compact" aria-label={`${name}の保存済みスコアを外す`} onClick={() => onChange({ ...value, scoreChange: null })}><X size={16} aria-hidden="true" />外す</Button>
      </div>
    ) : null}
    <FieldError id={`${fieldId}-error`}>{error}</FieldError>
  </div>
}
