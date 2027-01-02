'use client'

import choiceStyles from './choice-field.module.css'
import { inputPlaceholder } from './input-placeholder'
import { ChevronDown, Plus, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { FocusEvent, KeyboardEvent, MutableRefObject } from 'react'
import Checkbox from '@/components/shared/checkbox'
import { OptionMatch } from './combobox'
import type { ComboboxOption } from './combobox'
import MenuPortal from './menu-portal'
import { searchText } from './search-text'
import styles from './multi-select.module.css'
import { isImeComposing } from './ime'
import { joinDescribedBy, useFieldContext } from './field-context'
import { formatNumber } from '@/lib/format'

export type MultiSelectOption = ComboboxOption

export interface MultiSelectProps {
  'aria-label': string
  className?: string
  /** 候補なしのときの「＋ 新しく作る」の文。渡したときだけ出す。 */
  createLabel?: (query: string) => string
  /** 候補は選べるまま、新規追加だけを止める理由。 */
  createDisabledReason?: string
  defaultOpen?: boolean
  disabled?: boolean
  /** 候補なしの文。既定は「『○○』に合う候補はありません」。 */
  emptyText?: (query: string) => string
  /** 誤りの文。枠が赤くなり、下に何をすれば通るかを出す。 */
  error?: string
  id?: string
  /** 最初に入れておく絞り込みの文字（見本用）。 */
  initialQuery?: string
  /** 読み込み中は候補の場所を空けたまま「探しています…」を出す。 */
  loading?: boolean
  /** 欄に並べる札の上限。入り切らない分は「+N」。既定は 2。 */
  maxChips?: number
  name?: string
  onChange: (values: string[]) => void
  /** 「＋ 新しく作る」を押したとき。渡したときだけ候補なしの行に出す。 */
  onCreate?: (query: string) => void
  /** 入力欄と候補一覧の外へフォーカスが移ったとき。 */
  onBlurOutside?: (event: FocusEvent<HTMLDivElement>, context: { matchesCount: number }) => void
  /** 絞り込み・自由入力の文字を外から制御するとき。 */
  onQueryChange?: (query: string) => void
  options: MultiSelectOption[]
  placeholder?: string
  query?: string
  rootElementRef?: MutableRefObject<HTMLDivElement | null>
  values: string[]
}

/**
 * 複数選択。Pencil ★V8（V8.pen）「複数選ぶ（札＋N）」。
 *
 * 欄・候補の見た目と動きは Combobox（§1）と同じ。
 *
 * - 選んだものは札で並べ、入り切らない分は「+N」。+N を押すと一覧が開く
 * - 開いた一覧の頭に「N件選択中」「すべて外す」。選んでも閉じない
 * - 各行の頭は共通 Checkbox。行自体が option で、印は見た目だけ
 *   （押す・選ぶは行が受けるので、印に焦点は当てない）
 * - 空の欄で Backspace を押すと、最後の札を外す
 * - 件数は role=status で読む。Esc で閉じても打った文字は残す
 */
export default function MultiSelect({
  'aria-label': ariaLabel,
  className,
  createLabel,
  createDisabledReason,
  defaultOpen = false,
  disabled = false,
  emptyText,
  error,
  id,
  initialQuery,
  loading = false,
  maxChips = 2,
  name,
  onBlurOutside,
  onChange,
  onCreate,
  onQueryChange,
  options,
  placeholder = '選ぶ',
  query: controlledQuery,
  rootElementRef,
  values,
}: MultiSelectProps) {
  // Field の中に置くと、欄の誤り（赤）と説明の読み上げを受け取る。
  const field = useFieldContext()
  const invalid = Boolean(error) || Boolean(field?.invalid)
  const generatedId = useId()
  const inputId = id ?? field?.controlId ?? `${generatedId}-input`
  const listboxId = `${generatedId}-listbox`
  const errorId = `${generatedId}-error`
  const rootRef = useRef<HTMLDivElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(defaultOpen)
  const [ownQuery, setOwnQuery] = useState(initialQuery ?? '')
  const query = controlledQuery ?? ownQuery
  const updateQuery = (next: string) => {
    if (controlledQuery === undefined) setOwnQuery(next)
    onQueryChange?.(next)
  }
  const [activeIndex, setActiveIndex] = useState(0)

  const selected = values
    .map((value) => options.find((option) => option.value === value) ?? { value, label: value })
  const visibleChips = selected.slice(0, Math.max(1, maxChips))
  const overflowCount = selected.length - visibleChips.length

  const trimmed = query.trim()
  const loweredQuery = searchText(trimmed)
  const matches = options.filter((option) => trimmed === '' || searchText(option.label).includes(loweredQuery))
  const enabled = matches.filter((option) => !option.disabled)
  const active = enabled.length === 0 ? undefined : enabled[Math.min(activeIndex, enabled.length - 1)]
  const activeMatchIndex = active ? matches.findIndex((option) => option.value === active.value) : -1
  const canCreate =
    onCreate !== undefined && trimmed !== '' && !options.some((option) => option.label === trimmed)

  const toggle = (value: string) => {
    const option = options.find((candidate) => candidate.value === value)
    if (option?.disabled) return
    onChange(values.includes(value) ? values.filter((current) => current !== value) : [...values, value])
  }

  const clearAll = () => {
    onChange([])
  }

  const removeLast = () => {
    if (values.length === 0) return
    onChange(values.slice(0, -1))
  }

  const create = () => {
    if (!canCreate || disabled || createDisabledReason) return
    onCreate?.(trimmed)
    // 作った後は全体を見せる。打った文字は消す（作る対象が済んだため）。
    updateQuery('')
    setActiveIndex(0)
  }

  const move = (direction: 1 | -1) => {
    if (enabled.length === 0) return
    setActiveIndex((current) => (current + direction + enabled.length) % enabled.length)
  }

  const focusInput = () => {
    inputRef.current?.focus()
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 変換中のキー（確定の Enter・候補の上下・Esc）は日本語入力のもの。候補を選ばない。
    if (isImeComposing(event)) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(event.key === 'ArrowDown' ? 0 : Math.max(0, enabled.length - 1))
      } else {
        move(event.key === 'ArrowDown' ? 1 : -1)
      }
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (!open || enabled.length === 0) return
      event.preventDefault()
      setActiveIndex(event.key === 'Home' ? 0 : enabled.length - 1)
      return
    }
    if (event.key === 'Enter') {
      if (!open) {
        setOpen(true)
        return
      }
      event.preventDefault()
      if (active) toggle(active.value)
      else if (canCreate && matches.length === 0) create()
      return
    }
    if (event.key === 'Backspace' && query === '') {
      removeLast()
      return
    }
    if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  const statusText = !open ? '' : loading ? '探しています' : `${formatNumber(matches.length)}件の候補`

  return (
    <div
      ref={(node) => {
        rootRef.current = node
        if (rootElementRef) rootElementRef.current = node
      }}
      className={[styles.root, className].filter(Boolean).join(' ')}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null
        if (!rootRef.current?.contains(next) && !popupRef.current?.contains(next)) {
          setOpen(false)
          onBlurOutside?.(event, { matchesCount: matches.length })
        }
      }}
      data-design-node="WUVcz"
    >
      {name
        ? values.map((value) => <input key={value} type="hidden" name={name} value={value} disabled={disabled} />)
        : null}
      <div
        ref={fieldRef}
        data-choice-field data-choice-surface="select" data-choice-invalid={invalid || undefined} data-choice-disabled={disabled || undefined}
        className={[choiceStyles.frame, styles.field, open ? styles.open : null, invalid ? styles.invalid : null, disabled ? styles.disabled : null]
          .filter(Boolean)
          .join(' ')}
        onClick={() => {
          if (!disabled) {
            setOpen(true)
            focusInput()
          }
        }}
      >
        {visibleChips.map((chip) => (
          <span key={chip.value} data-choice-chip className={styles.chip} title={chip.label}>
            {chip.dot ? <span aria-hidden="true" data-dot={chip.dot} className={styles.dot} /> : null}
            <span className={styles.chipLabel}>{chip.label}</span>
            {!disabled ? (
              <button
                type="button"
                aria-label={`「${chip.label}」を外す`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation()
                  toggle(chip.value)
                  focusInput()
                }}
                className={styles.chipRemove}
              >
                <X aria-hidden="true" />
              </button>
            ) : null}
          </span>
        ))}
        {overflowCount > 0 ? (
          <button
            type="button"
            aria-label={`残り${formatNumber(overflowCount)}件を表示`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              setOpen(true)
              focusInput()
            }}
            className={styles.overflow}
          >
            +{overflowCount}
          </button>
        ) : null}
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          data-choice-trigger
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={open && active ? `${listboxId}-${activeMatchIndex}` : undefined}
          aria-autocomplete="list"
          aria-invalid={invalid || undefined}
          aria-describedby={joinDescribedBy(error ? errorId : undefined, field?.describedBy)}
          aria-busy={loading || undefined}
          autoComplete="off"
          disabled={disabled}
          placeholder={selected.length === 0 ? inputPlaceholder(placeholder) : undefined}
          value={query}
          onFocus={() => {
            if (!disabled) setOpen(true)
          }}
          onChange={(event) => {
            updateQuery(event.target.value)
            setActiveIndex(0)
            if (!disabled) setOpen(true)
          }}
          onKeyDown={onInputKeyDown}
          className={styles.input}
        />
        <ChevronDown data-choice-chevron aria-hidden="true" />
      </div>
      {open ? (
        <MenuPortal
          open={open}
          align="start"
          matchWidth
          getAnchor={() => fieldRef.current}
          onClose={() => setOpen(false)}
        >
        <div
          ref={popupRef}
          className={styles.popup}
          // 最上層では absolute 指定を無効にする（位置は器が決める）。
          style={{ position: 'static', width: '100%' }}
        >
          <div className={styles.summary}>
            <span>{formatNumber(values.length)}件選択中</span>
            <button
              type="button"
              disabled={disabled || values.length === 0}
              onMouseDown={(event) => event.preventDefault()}
              onClick={clearAll}
              className={styles.clearAll}
            >
              すべて外す
            </button>
          </div>
          {loading ? (
            <p className={styles.loading}>
              <span aria-hidden="true" className={styles.spinner} />
              探しています…
            </p>
          ) : matches.length > 0 ? (
            <ul id={listboxId} role="listbox" aria-label={`${ariaLabel}の候補`} className={styles.list}>
              {matches.map((option, index) => {
                const isActive = active !== undefined && option.value === active.value
                const isSelected = values.includes(option.value)
                return (
                  <li
                    key={option.value}
                    id={`${listboxId}-${index}`}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={option.disabled || undefined}
                    data-active={isActive || undefined}
                    title={option.hint ? `${option.label} ${option.hint}` : option.label}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => toggle(option.value)}
                    className={styles.option}
                  >
                    {/* 行の印は共通 Checkbox。押すのは行なので印に焦点は当てない。 */}
                    <span aria-hidden="true" className={styles.check}>
                      <Checkbox
                        checked={isSelected}
                        onCheckedChange={() => toggle(option.value)}
                        tabIndex={-1}
                        aria-label={option.label}
                        disabled={option.disabled}
                      />
                    </span>
                    {option.dot ? <span aria-hidden="true" data-dot={option.dot} className={styles.dot} /> : null}
                    <span className={styles.label}>
                      <OptionMatch label={option.label} query={trimmed} />
                    </span>
                    {option.hint ? <span className={styles.hint}>{option.hint}</span> : null}
                  </li>
                )
              })}
            </ul>
          ) : (
            <div className={styles.empty}>
              <p className={styles.emptyText}>{trimmed === '' ? '候補はありません' : (emptyText?.(trimmed) ?? `「${trimmed}」に合う候補はありません`)}</p>
              {canCreate ? (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={create}
                  disabled={Boolean(createDisabledReason)}
                  title={createDisabledReason}
                  className={styles.create}
                >
                  <Plus aria-hidden="true" />
                  {createLabel?.(trimmed) ?? `「${trimmed}」を新しく作る`}
                </button>
              ) : null}
            </div>
          )}
        </div>
        </MenuPortal>
      ) : null}
      {open ? (
        <span role="status" className={styles.status}>
          {statusText}
        </span>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
