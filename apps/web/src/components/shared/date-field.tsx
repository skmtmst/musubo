'use client'

import { jstDate } from '@/lib/jst-datetime'
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import MenuPortal from './menu-portal'
import Button from './button'
import selectStyles from './select-menu.module.css'
import choiceStyles from './choice-field.module.css'
import styles from './date-field.module.css'
import { joinDescribedBy, useFieldContext } from './field-context'

/**
 * 日付の選択。Pencil ★V8（V8.pen）「日付の入力（カレンダー）」。
 *
 * ブラウザ任せの `<input type="date">` は、表示が英語の書式になり、画面ごとに見た目も違った。
 * 値は今までどおり `YYYY-MM-DD` の文字列（空は ''）で受け渡すので、`type="date"` の
 * `value` / `onChange(event.target.value)` をそのまま置き換えられる。
 *
 * - 表示は「2026年9月23日（水）」。暦は6週を常に出す（月によって高さが変わらない）
 * - キーボード：欄で Enter・↓ で開く／矢印で1日・1週／PageUp・PageDown で月／Home・End で週の端／
 *   Enter・Space・日の押下で即時反映／確定で閉じる／Esc・キャンセルで開く前の日付に戻して欄へ戻る
 * - 動き：暦は motion-fast で欄の下から出る。月送りは段が 12px 横から薄く入る（motion-base）
 */
export default function DateField({
  value,
  onChange,
  inline = false,
  min,
  max,
  disabled = false,
  invalid = false,
  size = 'standard',
  displayFormat = 'full',
  birthday = false,
  clearable = true,
  placeholder = '日付を選ぶ',
  id,
  name,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
}: {
  value: string
  /** 日時選択などの窓内に暦だけを表示する。 */
  inline?: boolean
  onChange: (value: string) => void
  min?: string
  max?: string
  disabled?: boolean
  invalid?: boolean
  size?: 'standard' | 'compact' | 'hours'
  /** 狭い道具欄では月日だけを表示。年を含む全文はtitleと暦に残す。 */
  displayFormat?: 'full' | 'short' | 'day' | 'date'
  /** 生年月日の欄。空なら1990年1月から開き、見出しの年・月を押すと一覧から選べる。今日より後は選べない。 */
  birthday?: boolean
  /** false で「日付を消す」の×を出さない（日付が必ず要る欄。業種ダッシュボードの日付の段）。既定は出す。 */
  clearable?: boolean
  placeholder?: string
  id?: string
  name?: string
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
}) {
  // Field の中に置くと、欄の誤り（赤）と説明の読み上げを受け取る。
  const field = useFieldContext()
  invalid = invalid || Boolean(field?.invalid)
  const autoId = useId()
  const fieldId = id ?? field?.controlId ?? autoId
  const dialogId = `${fieldId}-calendar`
  const selected = parseDate(value)
  const startDate = () => selected ?? (birthday ? new Date(BIRTHDAY_START_YEAR, 0, 1) : today())
  const [open, setOpen] = useState(inline)
  const [draftValue, setDraftValue] = useState(value)
  const openedValue = useRef(value)
  const emittedValue = useRef(value)
  const acceptedValues = useRef<Set<string>>(new Set([value]))
  if (open && !inline && value === emittedValue.current && acceptedValues.current.size > 1) {
    acceptedValues.current = new Set([value])
  }
  const [focused, setFocused] = useState<Date>(startDate)
  const [view, setView] = useState<'days' | 'years' | 'months'>('days')
  const [jumped, setJumped] = useState(false)
  const [slide, setSlide] = useState<'next' | 'prev' | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const openRef = useRef(open)
  openRef.current = open
  /*
   * 暦は最上層（MenuPortal）へ遅れて装着される。開いた直後の effect では
   * まだ節が無く焦点を移せないので、付いた時点で選んだ日へ焦点を移す。
   * 月送りの付け替えは下の effect（[open, focused]）が担う。
   */
  const gridCallbackRef = useCallback((node: HTMLDivElement | null) => {
    gridRef.current = node
    if (node && openRef.current) {
      node.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus()
    }
  }, [])

  const month = useMemo(() => new Date(focused.getFullYear(), focused.getMonth(), 1), [focused])
  const days = useMemo(() => sixWeeks(month), [month])
  const minDate = parseDate(min ?? '')
  const maxDate = parseDate(max ?? '') ?? (birthday ? today() : null)
  const isDisabled = (day: Date) => Boolean((minDate && day < minDate) || (maxDate && day > maxDate))
  const draftDate = parseDate(draftValue)
  const draftInvalid = Boolean(draftValue && (!draftDate || isDisabled(draftDate)))
  const stale = open && !inline && !acceptedValues.current.has(value)
  // 年・月だけ選んで確定すると前の日付のまま閉じてしまうので、日を押すまで確定させない。
  const dayMissing = jumped && !(draftDate && draftDate.getFullYear() === focused.getFullYear() && draftDate.getMonth() === focused.getMonth())
  const confirmDisabled = disabled || stale || draftInvalid || dayMissing
  const confirmReason = stale ? 'ほかで日付が変わりました。開き直してください。' : draftInvalid ? '選んだ日付を確認してください。' : disabled ? '日付を変更できません。' : undefined

  useEffect(() => {
    if (inline) setDraftValue(value)
  }, [inline, value])

  // 外側を押したときの扱いは MenuPortal に任せる（箱の中の日付押しで閉じない）。

  useEffect(() => {
    if (!open) return
    gridRef.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus()
  }, [open, focused])

  useEffect(() => {
    if (!open || inline) return
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || document.getElementById(dialogId)?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [open, dialogId, inline])

  const openCalendar = () => {
    if (disabled) return
    openedValue.current = value
    emittedValue.current = value
    acceptedValues.current = new Set([value])
    setDraftValue(value)
    setFocused(startDate())
    setView('days')
    setJumped(false)
    setSlide(null)
    setOpen(true)
  }

  const close = () => {
    setOpen(false)
    triggerRef.current?.focus()
  }

  const emitImmediate = (next: string) => {
    if (disabled || stale) return
    const nextDate = parseDate(next)
    if (next && (!nextDate || isDisabled(nextDate))) return
    setDraftValue(next)
    if (next !== emittedValue.current) {
      acceptedValues.current = new Set([value, next])
      emittedValue.current = next
      onChange(next)
    }
  }

  const cancel = () => {
    if (!disabled && !stale && emittedValue.current !== openedValue.current) {
      const revert = openedValue.current
      acceptedValues.current = new Set([value, revert])
      emittedValue.current = revert
      onChange(revert)
    }
    setDraftValue(openedValue.current)
    close()
  }

  // Esc は開く前の値へ戻して欄へ戻すため、箱の中に焦点があっても欄側で閉じる。
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel
  useEffect(() => {
    if (!open || inline) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') cancelRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, inline])

  const moveTo = (next: Date) => {
    if (next.getFullYear() !== focused.getFullYear() || next.getMonth() !== focused.getMonth()) {
      setSlide(next > focused ? 'next' : 'prev')
      if (birthday) setJumped(true)
    }
    setFocused(next)
  }

  // 年・月を選んだとき、無い日（2月30日など）と選べない先の日は、いちばん近い日に寄せる。
  const jumpTo = (year: number, monthIndex: number) => {
    const next = new Date(year, monthIndex, 1)
    next.setDate(Math.min(focused.getDate(), new Date(year, monthIndex + 1, 0).getDate()))
    setSlide(null)
    setJumped(true)
    setFocused(maxDate && next > maxDate ? maxDate : next)
  }

  const choose = (day: Date) => {
    if (isDisabled(day)) return
    setJumped(false)
    const next = formatValue(day)
    if (inline) {
      setDraftValue(next)
      onChange(next)
    } else {
      emitImmediate(next)
    }
    moveTo(day)
  }

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, () => Date> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      PageUp: () => addMonths(focused, -1),
      PageDown: () => addMonths(focused, 1),
      Home: () => addDays(focused, -focused.getDay()),
      End: () => addDays(focused, 6 - focused.getDay()),
    }
    if (step[event.key]) {
      event.preventDefault()
      moveTo(step[event.key]())
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      choose(focused)
    }
  }

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && open && !inline) {
      event.preventDefault()
      cancel()
    }
  }

  const calendar = (
        <div
          id={dialogId}
          role={inline ? 'group' : 'dialog'}
          aria-label="日付を選ぶ"
          className={[styles.popover, inline ? styles.inlineCalendar : undefined].filter(Boolean).join(' ')}
          // 最上層では absolute 指定を無効にする（位置は器が決める）。
          style={{ position: 'static' }}
          // 箱の中の押下はここで止める。呼び出し側が `<label>` で欄全体を包んでいると、
          // 箱の中の押下がラベル経由で欄本体へ再送達して開閉が裏返る。
          onClick={(event) => event.stopPropagation()}
        >
          <div className={styles.header}>
            <button type="button" className={styles.nav} aria-label="前の月" onClick={() => { setView('days'); moveTo(addMonths(focused, -1)) }}>
              <ChevronLeft aria-hidden="true" />
            </button>
            {birthday ? <div className={styles.jump}>
              <button type="button" className={styles.jumpButton} aria-expanded={view === 'years'} aria-label={`${month.getFullYear()}年。年を選ぶ`} onClick={() => setView(view === 'years' ? 'days' : 'years')}>{`${month.getFullYear()}年`}<ChevronDown aria-hidden="true" /></button>
              <button type="button" className={styles.jumpButton} aria-expanded={view === 'months'} aria-label={`${month.getMonth() + 1}月。月を選ぶ`} onClick={() => setView(view === 'months' ? 'days' : 'months')}>{`${month.getMonth() + 1}月`}<ChevronDown aria-hidden="true" /></button>
            </div> : <p className={styles.month} aria-live="polite">{`${month.getFullYear()}年${month.getMonth() + 1}月`}</p>}
            <button type="button" className={styles.nav} aria-label="次の月" onClick={() => { setView('days'); moveTo(addMonths(focused, 1)) }}>
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
          {view === 'years' ? <JumpList label="年" values={birthdayYears(focused)} current={focused.getFullYear()} text={(year) => `${year}年`} onChoose={(year) => { jumpTo(year, focused.getMonth()); setView('months') }} />
            : view === 'months' ? <JumpList label="月" values={MONTHS} current={focused.getMonth() + 1} text={(item) => `${item}月`} isOff={(item) => Boolean(maxDate && new Date(focused.getFullYear(), item - 1, 1) > maxDate)} onChoose={(item) => { jumpTo(focused.getFullYear(), item - 1); setView('days') }} />
            : <>
          <div className={styles.weekdays} aria-hidden="true">
            {WEEKDAYS.map((label, index) => (
              <span key={label} data-weekday={index === 0 ? 'sun' : index === 6 ? 'sat' : undefined}>{label}</span>
            ))}
          </div>
          <div
            ref={gridCallbackRef}
            role="grid"
            aria-label={`${month.getFullYear()}年${month.getMonth() + 1}月`}
            className={styles.grid}
            data-slide={slide ?? undefined}
            key={formatValue(month)}
            onKeyDown={onGridKeyDown}
          >
            {[0, 1, 2, 3, 4, 5].map((week) => (
              <div role="row" key={week} className={styles.week}>
                {days.slice(week * 7, week * 7 + 7).map((day) => {
                  const inMonth = day.getMonth() === month.getMonth()
                  const draftDate = parseDate(draftValue)
                  const isSelected = Boolean(draftDate && sameDay(day, draftDate))
                  const isToday = sameDay(day, today())
                  const off = isDisabled(day)
                  return (
                    <div role="gridcell" key={formatValue(day)} aria-selected={isSelected || undefined}>
                      <button
                        type="button"
                        tabIndex={sameDay(day, focused) ? 0 : -1}
                        className={styles.day}
                        data-outside={inMonth ? undefined : true}
                        data-selected={isSelected || undefined}
                        data-today={isToday || undefined}
                        aria-disabled={off || undefined}
                        aria-label={`${formatLabel(day)}${isToday ? '、今日' : ''}`}
                        onClick={() => choose(day)}
                      >
                        {day.getDate()}
                      </button>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          </>}
          {dayMissing ? <p className={styles.dayHint} role="status">日を選んでください</p> : null}
          {!inline ? <div className={styles.footer}>
            <div className={styles.footerGroup}>
              {birthday ? null : <Button type="button" size="inline" variant="text" textTone="accent" disabled={isDisabled(today())} onClick={() => choose(today())}>今日</Button>}
              <Button type="button" size="inline" variant="text" textTone="quiet" onClick={() => { setDraftValue(''); setJumped(false); if (clearable) emitImmediate('') }}>消す</Button>
            </div>
            <div className={styles.footerGroup}>
              <Button type="button" size="compact" variant="secondary" onClick={cancel}>キャンセル</Button>
              <Button type="button" size="compact" variant="primary" disabled={confirmDisabled} disabledReason={confirmReason} onClick={() => { if (confirmDisabled) return; emitImmediate(draftValue); close() }}>確定</Button>
            </div>
          </div> : <div className={styles.footer}><Button type="button" size="inline" variant="text" textTone="accent" disabled={isDisabled(today())} onClick={() => choose(today())}>今日</Button></div>}
        </div>
  )

  return (
    <div ref={rootRef} className={[styles.root, className].filter(Boolean).join(' ')} onKeyDown={onRootKeyDown}>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      {!inline ? <><button
        ref={triggerRef}
        id={fieldId}
        type="button"
        className={clearable ? styles.field : `${styles.field} ${choiceStyles.frame}`}
        data-choice-field={!clearable || undefined}
        data-choice-invalid={!clearable && invalid || undefined}
        data-choice-disabled={!clearable && disabled || undefined}
        data-input-field
        data-size={size}
        data-clearable={selected && !disabled && clearable || undefined}
        disabled={disabled}
        data-invalid={invalid || undefined}
        // 狭い欄で切れても、重ねれば全文が読める（短い文字列は1行省略＋titleの決まり）。
        title={selected ? formatLabel(selected) : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-required={field?.required || undefined} aria-invalid={invalid || undefined}
        aria-describedby={joinDescribedBy(ariaDescribedBy, field?.describedBy)}
        data-open={open || undefined}
        onClick={() => (open ? setOpen(false) : openCalendar())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault()
            openCalendar()
          }
        }}
      >
        <Calendar aria-hidden="true" className={styles.icon} />
        <span className={selected ? styles.value : styles.placeholder}>{selected ? displayFormat === 'short' ? `${selected.getMonth() + 1}/${selected.getDate()}（${WEEKDAYS[selected.getDay()]}）` : displayFormat === 'date' ? `${selected.getFullYear()}年${selected.getMonth() + 1}月${selected.getDate()}日` : displayFormat === 'day' ? `${selected.getMonth() + 1}月${selected.getDate()}日（${WEEKDAYS[selected.getDay()]}）` : formatLabel(selected) : placeholder}</span>
        <ChevronDown aria-hidden="true" data-choice-chevron={!clearable || undefined} className={styles.chevron} />
      </button>
      {selected && !disabled && clearable ? (
        <button type="button" className={styles.clear} aria-label="日付を消す" onClick={() => onChange('')}>
          <X aria-hidden="true" />
        </button>
      ) : null}

      </> : null}
      {inline ? calendar : open ? (
        <MenuPortal
          open={open}
          align="start"
          getAnchor={() => triggerRef.current}
          onClose={() => setOpen(false)}
          onEscape={cancel}
          className={selectStyles.surface}
        >
{calendar}
        </MenuPortal>
      ) : null}
    </div>
  )
}

/** 生年月日の年・月の一覧。いま開いている年・月に焦点を置き、真ん中に見せる。 */
function JumpList({ label, values, current, text, isOff, onChoose }: { label: string; values: number[]; current: number; text: (value: number) => string; isOff?: (value: number) => boolean; onChoose: (value: number) => void }) {
  const currentRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const button = currentRef.current, list = button?.parentElement
    if (!button || !list) return
    list.scrollTop = button.offsetTop - (list.clientHeight - button.offsetHeight) / 2
    button.focus({ preventScroll: true })
  }, [])
  return <div className={styles.jumpList} role="group" aria-label={`${label}を選ぶ`}>
    {values.map((value) => <button key={value} ref={value === current ? currentRef : undefined} type="button" className={styles.jumpItem} data-selected={value === current || undefined} aria-current={value === current || undefined} disabled={isOff?.(value)} onClick={() => onChoose(value)}>{text(value)}</button>)}
  </div>
}

const BIRTHDAY_START_YEAR = 1990
const BIRTHDAY_FIRST_YEAR = 1920
const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1)

function birthdayYears(focused: Date): number[] {
  const first = Math.min(BIRTHDAY_FIRST_YEAR, focused.getFullYear()), last = Math.max(today().getFullYear(), focused.getFullYear())
  return Array.from({ length: last - first + 1 }, (_, index) => first + index)
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

function today(): Date {
  return parseDate(jstDate())!
}

/** `YYYY-MM-DD`（`YYYY-MM-DDTHH:mm` の日付部分も可）を、その日の 0 時の Date にする。 */
export function parseDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 「2026年9月23日（水）」 */
export function formatLabel(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日（${WEEKDAYS[date.getDay()]}）`
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

function addMonths(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1)
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), last))
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** その月の1日を含む週の日曜から、6週・42日。 */
function sixWeeks(month: Date): Date[] {
  const start = addDays(month, -month.getDay())
  return Array.from({ length: 42 }, (_, index) => addDays(start, index))
}
