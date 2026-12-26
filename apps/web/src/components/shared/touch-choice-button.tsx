'use client'

import { type ButtonHTMLAttributes, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from 'react'
import { usePermissionLockTip } from './permission-lock-tip'
import styles from './touch-choice-button.module.css'

export interface TouchChoiceButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'aria-pressed'> {
  children: ReactNode
  /** 選択状態。渡したときは aria-pressed と選択時の配色を部品側で持つ。 */
  selected?: boolean
  /** 1行の札（既定）か、2行以上の情報を載せる横幅いっぱいの候補札か。 */
  variant?: 'chip' | 'card'
  /** 横並びの親の中で同じ比率で広がる。 */
  grow?: boolean
  /** 条件により選べない理由。焦点・ホバー・タップで吹き出しを出す。 */
  disabledReason?: string | null
  /** 権限により操作できない理由。焦点・ホバー・タップで吹き出しを出す。 */
  lockedReason?: string | null
  ref?: Ref<HTMLButtonElement>
}

/**
 * 指で押す大きさ（高さ44px以上）を保証する選択ボタン。
 * 選択中の見た目、押せない状態と理由の吹き出し、aria-pressed、キーボード焦点の輪を1か所で持つ。
 */
export default function TouchChoiceButton({
  children,
  selected,
  variant = 'chip',
  grow = false,
  type = 'button',
  disabled = false,
  disabledReason,
  lockedReason,
  ref,
  onClick,
  onKeyDown,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  onDoubleClick,
  ...rest
}: TouchChoiceButtonProps) {
  const reason = lockedReason || disabledReason || null
  const lock = usePermissionLockTip<HTMLButtonElement>(reason, rest['aria-describedby'])
  const ariaLocked = rest['aria-disabled'] === true || rest['aria-disabled'] === 'true'
  const unavailable = Boolean(disabled || reason || ariaLocked)
  const isPicked = Boolean(selected) && !unavailable

  const setRefs = (element: HTMLButtonElement | null) => {
    lock.ref.current = element
    if (typeof ref === 'function') ref(element)
    else if (ref) ref.current = element
  }

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (lock.handlers) {
      lock.handlers.onClick(event)
      return
    }
    if (unavailable) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    onClick?.(event)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (lock.handlers) {
      lock.handlers.onKeyDown(event)
      if (event.defaultPrevented) return
    }
    if (unavailable && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    onKeyDown?.(event)
  }

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    lock.handlers?.onPointerDown(event)
    if (!reason) onPointerDown?.(event)
  }

  return (
    <>
      <button
        {...rest}
        ref={setRefs}
        type={type}
        data-part="touch-choice"
        className={`${variant === 'card' ? styles.card : styles.chip}${grow ? ` ${styles.grow}` : ''}${isPicked ? ` ${variant === 'card' ? styles.cardSelected : styles.chipSelected}` : ''}${unavailable ? ` ${styles.unavailable}` : ''}`}
        aria-pressed={selected !== undefined ? Boolean(selected) : undefined}
        disabled={reason ? false : disabled}
        aria-disabled={lock.handlers?.['aria-disabled'] ?? rest['aria-disabled']}
        aria-describedby={lock.handlers?.['aria-describedby'] ?? rest['aria-describedby']}
        data-permission-locked={lockedReason ? '' : undefined}
        data-no-name-tip={lock.handlers?.['data-no-name-tip']}
        title={reason ? undefined : rest.title}
        onPointerEnter={(event) => {
          lock.handlers?.onPointerEnter(event)
          onPointerEnter?.(event)
        }}
        onPointerLeave={(event) => {
          lock.handlers?.onPointerLeave(event)
          onPointerLeave?.(event)
        }}
        onPointerDown={handlePointerDown}
        onFocus={(event) => {
          lock.handlers?.onFocus()
          onFocus?.(event)
        }}
        onBlur={(event) => {
          lock.handlers?.onBlur()
          onBlur?.(event)
        }}
        onClick={handleClick}
        onDoubleClick={(event) => {
          if (lock.handlers) {
            lock.handlers.onDoubleClick(event)
            return
          }
          if (unavailable) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          onDoubleClick?.(event)
        }}
        onKeyDown={handleKeyDown}
      >
        {children}
      </button>
      {lock.node}
    </>
  )
}

export { TouchChoiceButton }
