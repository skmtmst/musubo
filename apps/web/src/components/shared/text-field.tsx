'use client'

import { inputPlaceholder } from './input-placeholder'
import { forwardRef, useEffect, useRef, useState, type ForwardedRef, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { guardCompositionEnter } from './composition-enter'
import { joinDescribedBy, useFieldContext } from './field-context'
import styles from './text-field.module.css'
import { useContentChangeAccess, type ContentChangeAccess } from './use-content-change-access'
import { usePermissionLockTip } from './permission-lock-tip'

/*
 * 入力欄の正本（★V8 共通部品 Ume2U「入力欄」・i5BW8b「入力欄/複数行」・fDAyI「入力欄/エラー」）。
 *
 * 入力欄はこのファイルの2つだけ。form-controls.tsx の TextInput・TextArea は
 * ここを呼ぶだけの薄い包み（管理画面 の見た目の差だけを足す）。
 *
 * `Field`（form-controls.tsx）の中に置くと、説明・誤りの文・文字数の id を
 * aria-describedby に、誤りの有無を aria-invalid に、必須を aria-required に
 * 自動で付ける。呼ぶ側が直接渡した値はそのまま残し、足し合わせる。
 */

type ControlLeading = 'tight' | 'hq' | 'compact' | 'snug' | 'normal' | 'body' | 'field' | 'relaxed'
type ControlOwnProps = ContentChangeAccess & { invalid?: boolean; className?: string; /** 計算値だけに使う読み取り専用の欄。 */ derived?: boolean; textSize?: 'body' | 'caption'; monospace?: boolean; tone?: 'secondary'; radius?: 'card' | 'mini'; lineHeight?: ControlLeading }

/** 読む・選択する操作は残し、値の変更だけを描画時と現在の両方で拒む。 */
function useTextControlAccess<T extends HTMLInputElement | HTMLTextAreaElement>(policy: ContentChangeAccess, ref: ForwardedRef<T>, describedBy?: string) {
  const provided = policy.lockedReason !== undefined || policy.canChangeNow !== undefined
  const access = useContentChangeAccess({ ...policy, disabled: provided ? policy.disabled : undefined })
  const lock = usePermissionLockTip<T>(access.lockedReason, describedBy)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const controlRef = (node: T | null) => {
    lock.ref.current = node
    if (typeof ref === 'function') ref(node)
    else if (ref) ref.current = node
  }
  return { ...access, lock, ref: access.provided ? controlRef : ref,
    canChangeNow: () => (!access.provided || mounted.current) && access.canChangeNow() }
}

function useControlA11y(props: {
  id?: string
  invalid?: boolean
  required?: boolean
  'aria-describedby'?: string
  'aria-invalid'?: InputHTMLAttributes<HTMLInputElement>['aria-invalid']
  'aria-required'?: InputHTMLAttributes<HTMLInputElement>['aria-required']
}) {
  const field = useFieldContext()
  const invalid = Boolean(props.invalid) || Boolean(field?.invalid)
  return {
    id: props.id ?? field?.controlId,
    'aria-label': field?.label,
    'aria-describedby': joinDescribedBy(props['aria-describedby'], field?.describedBy),
    'aria-invalid': props['aria-invalid'] ?? (invalid || undefined),
    'aria-required': props['aria-required'] ?? (field?.required && !props.required ? true : undefined),
    invalid,
  }
}

/**
 * 1行の入力欄（Ume2U）。幅は持たない（`width: 100%` で親に合わせる）。
 * 列の幅は呼び出し側で決める。
 */
export const TextField = forwardRef<
  HTMLInputElement,
  ControlOwnProps & { controlHeight?: 'tall' | 'xl'; presentation?: 'touch'; bordered?: boolean; padding?: 'none' | 'xs' | 'sm' | 'compact' | 'md' | 'lg' } & Omit<InputHTMLAttributes<HTMLInputElement>, 'className'>
>(function TextField({ textSize, monospace, tone, radius, lineHeight, controlHeight, presentation, bordered, padding, derived, invalid, className, id, required, 'aria-describedby': describedBy, 'aria-invalid': ariaInvalid, 'aria-required': ariaRequired, onKeyDown, lockedReason, canChangeNow, ...rest }, ref) {
  const a11y = useControlA11y({ id, invalid, required, 'aria-describedby': describedBy, 'aria-invalid': ariaInvalid, 'aria-required': ariaRequired })
  const access = useTextControlAccess<HTMLInputElement>({ disabled: rest.disabled, lockedReason, canChangeNow }, ref, a11y['aria-describedby'])
  return (
    <><input
      ref={access.ref}
      type="text"
      data-design-node="Ume2U"
      data-text-size={textSize}
      data-monospace={monospace || undefined}
      data-tone={tone}
      data-radius={radius}
      data-leading={lineHeight}
      data-control-height={controlHeight}
      data-presentation={presentation}
      data-bordered={bordered || undefined}
      data-padding={padding}
      data-input-field
      {...rest}
      disabled={lockedReason ? false : rest.disabled || access.disabled}
      readOnly={derived || rest.readOnly || (access.provided && access.blocked)}
      {...access.lock.handlers}
      onClick={access.provided ? event => { if (access.canChangeNow()) rest.onClick?.(event); else access.lock.handlers?.onClick(event) } : rest.onClick}
      onChange={access.provided ? event => { if (access.canChangeNow()) rest.onChange?.(event) } : rest.onChange}
      onInput={access.provided ? event => { if (access.canChangeNow()) rest.onInput?.(event) } : rest.onInput}
      onFocus={lockedReason ? event => { access.lock.handlers?.onFocus(); rest.onFocus?.(event) } : rest.onFocus}
      onBlur={lockedReason ? event => { access.lock.handlers?.onBlur(); rest.onBlur?.(event) } : rest.onBlur}
      data-look={derived ? 'derived' : (rest as Record<string, unknown>)['data-look'] as string | undefined}
      placeholder={inputPlaceholder(rest.placeholder)}
      onKeyDown={guardCompositionEnter(lockedReason ? event => { access.lock.handlers?.onKeyDown(event); if (!event.defaultPrevented) onKeyDown?.(event) } : onKeyDown)}
      id={a11y.id}
      required={required}
      aria-label={rest['aria-label'] ?? a11y['aria-label']}
      aria-describedby={access.lock.handlers?.['aria-describedby'] ?? a11y['aria-describedby']}
      aria-invalid={a11y['aria-invalid']}
      aria-required={a11y['aria-required']}
      className={[styles.field, styles.single, a11y.invalid && styles.invalid, className].filter(Boolean).join(' ')}
    />{access.lock.node}</>
  )
})

/** 前後に固定文字を添える1行欄。縦のFieldではlayout=fieldで高さを保つ。 */
export const AffixedTextField = forwardRef<
  HTMLInputElement,
  ControlOwnProps & { startAdornment?: ReactNode; endAdornment?: ReactNode; monospace?: boolean; layout?: 'inline' | 'field' } & Omit<InputHTMLAttributes<HTMLInputElement>, 'className'>
>(function AffixedTextField({ startAdornment, endAdornment, monospace, layout = 'inline', className, style, ...props }, ref) {
  const a11y = useControlA11y(props)
  return <span className={[styles.field, styles.single, styles.affixed, className].filter(Boolean).join(' ')}
    data-input-field style={style} aria-invalid={a11y['aria-invalid']} data-look={props.derived ? 'derived' : undefined} data-disabled={props.disabled || undefined} data-permission-locked={props.lockedReason ? '' : undefined} data-monospace={monospace || undefined} data-affixed-layout={layout}>
    {startAdornment !== undefined && <span className={styles.adornment} aria-hidden="true">{startAdornment}</span>}
    <TextField {...props} ref={ref} className={styles.affixedControl} />
    {endAdornment !== undefined && <span className={styles.adornment} aria-hidden="true">{endAdornment}</span>}
  </span>
})

/**
 * 複数行の入力欄（i5BW8b）。決まりは部品の中で持つ：
 * - 縦にだけ手で広げられる（横は広げられない）
 * - 最小の高さは 120px（★V8 の今の値）
 * 画面の側で resize を変えない。
 */
export const TextArea = forwardRef<
  HTMLTextAreaElement,
  ControlOwnProps & { action?: ReactNode; compact?: boolean; density?: 'regular' | 'compact'; height?: 'post' | 'reply' | 'dialog' | 'reason' | 'compose' | 'inquiry' | 'short'; padding?: 'snug' | 'compact' | 'inline' | 'md'; borderless?: boolean; size?: 'short' | 'single-row' | 'expandable' } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'>
>(function TextArea({ textSize, monospace, tone, radius, lineHeight, padding, borderless, action, derived, compact, density, height, size, invalid, className, id, required, 'aria-describedby': describedBy, 'aria-invalid': ariaInvalid, 'aria-required': ariaRequired, onKeyDown, lockedReason, canChangeNow, ...rest }, ref) {
  const a11y = useControlA11y({ id, invalid, required, 'aria-describedby': describedBy, 'aria-invalid': ariaInvalid, 'aria-required': ariaRequired })
  const access = useTextControlAccess<HTMLTextAreaElement>({ disabled: rest.disabled, lockedReason, canChangeNow }, ref, a11y['aria-describedby'])
  const [uncontrolledValue, setUncontrolledValue] = useState(() => String(rest.defaultValue ?? ''))
  const currentText = rest.value !== undefined ? String(rest.value) : uncontrolledValue
  const expandable = size === 'expandable'
  const hasExpandableValue = expandable && currentText.length > 0
  const collapsedPreview = hasExpandableValue
    ? (() => {
        const lines = currentText.split(/\r?\n/)
        return lines.length > 1 ? `${lines[0] ?? ''}…` : (lines[0] ?? '')
      })()
    : ''
  const control = <textarea
      ref={access.ref}
      data-design-node="i5BW8b"
      data-text-size={textSize}
      data-monospace={monospace || undefined}
      data-tone={tone}
      data-radius={radius}
      data-leading={lineHeight}
      data-area-padding={padding}
      data-borderless={borderless || undefined}
      data-input-field
      data-density={density}
      data-height={height}
      data-expandable={expandable ? '' : undefined}
      data-has-preview={hasExpandableValue ? '' : undefined}
      {...rest}
      title={rest.title ?? (hasExpandableValue ? currentText : undefined)}
      disabled={lockedReason ? false : rest.disabled || access.disabled}
      readOnly={derived || rest.readOnly || (access.provided && access.blocked)}
      {...access.lock.handlers}
      onClick={access.provided ? event => { if (access.canChangeNow()) rest.onClick?.(event); else access.lock.handlers?.onClick(event) } : rest.onClick}
      onChange={event => {
        if (access.provided && !access.canChangeNow()) return
        if (rest.value === undefined) setUncontrolledValue(event.currentTarget.value)
        rest.onChange?.(event)
      }}
      onInput={event => {
        if (access.provided && !access.canChangeNow()) return
        if (rest.value === undefined) setUncontrolledValue(event.currentTarget.value)
        rest.onInput?.(event)
      }}
      onFocus={lockedReason ? event => { access.lock.handlers?.onFocus(); rest.onFocus?.(event) } : rest.onFocus}
      onBlur={event => {
        if (expandable) {
          event.currentTarget.scrollTop = 0
          if (event.currentTarget.style.height) event.currentTarget.style.height = ''
        }
        if (lockedReason) access.lock.handlers?.onBlur()
        rest.onBlur?.(event)
      }}
      placeholder={inputPlaceholder(rest.placeholder)}
      onKeyDown={guardCompositionEnter(lockedReason ? event => { access.lock.handlers?.onKeyDown(event); if (!event.defaultPrevented) onKeyDown?.(event) } : onKeyDown)}
      id={a11y.id}
      required={required}
      aria-label={rest['aria-label'] ?? a11y['aria-label']}
      aria-describedby={access.lock.handlers?.['aria-describedby'] ?? a11y['aria-describedby']}
      aria-invalid={a11y['aria-invalid']}
      aria-required={a11y['aria-required']}
      className={[styles.field, styles.multi, action && styles.composedControl, compact && styles.multiCompact, size === 'short' && styles.multiShort, size === 'single-row' && styles.multiSingleRow, expandable && styles.multiExpandable, a11y.invalid && styles.invalid, className].filter(Boolean).join(' ')}
    />
  const renderedControl = expandable ? (
    <span className={styles.expandableWrap} data-expandable-wrap="">
      {control}
      {hasExpandableValue ? <span className={styles.expandablePreview} data-expandable-preview="" aria-hidden="true">{collapsedPreview}</span> : null}
    </span>
  ) : control
  return <>{action ? <div className={styles.composedArea} data-input-field>{renderedControl}<div className={styles.areaAction}>{action}</div></div> : renderedControl}{access.lock.node}</>
})

/** 札や補助ボタンを含む入力の外枠。文字欄の線は、この箱の1本にまとめる。 */
export function InputFieldFrame(props: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} data-input-field />
}
