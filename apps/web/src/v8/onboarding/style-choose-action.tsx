'use client'

import { useEffect, useRef } from 'react'
import type { AccountStyle } from '@line-crm/shared'
import Button from '@/components/shared/button'
import StatusBadge from '@/components/shared/status-badge'

export const STYLE_CHOOSE_ACTION_ID = 'style-choose-action'

/**
 * unavailableReason があるときは、見ているスタイルを選べない。押せない形にし、理由は呼ぶ側が帯の下の 1 行（reasonId）に出す。
 * ボタンの間に理由を挟むと、隣のボタンが次の行へ落ちるため。
 */
export default function StyleChooseAction({ viewing, chosen, onChoose, disabled, primary = false, unavailableReason = null, reasonId, invalid = false }: {
  viewing: AccountStyle; chosen: AccountStyle | null; onChoose: (style: AccountStyle) => void; disabled: boolean; primary?: boolean; unavailableReason?: string | null; reasonId?: string; invalid?: boolean
}) {
  const selectedRef = useRef<HTMLSpanElement>(null)
  const selectedButtonRef = useRef<HTMLButtonElement>(null)
  const pending = useRef<AccountStyle | null>(null)
  useEffect(() => {
    if (pending.current && pending.current !== viewing) {
      pending.current = null
      return
    }
    if (pending.current === chosen && chosen === viewing) { (selectedButtonRef.current ?? selectedRef.current)?.focus(); pending.current = null }
  }, [chosen, viewing])
  const handleChoose = () => {
    if (disabled || unavailableReason) return
    pending.current = viewing
    onChoose(viewing)
  }
  if (chosen === viewing && primary) return <Button ref={selectedButtonRef} variant="primary" aria-disabled="true">選んでいます</Button>
  if (chosen === viewing) {
    return <span ref={selectedRef} tabIndex={-1}><StatusBadge tone="success" dot>選んでいます</StatusBadge></span>
  }
  const button = (
    <Button
      id={primary ? undefined : 'style-choice-pick'}
      variant={primary ? 'primary' : 'secondary'}
      invalid={invalid || undefined}
      onClick={handleChoose}
      disabled={disabled || Boolean(unavailableReason)}
      aria-describedby={unavailableReason ? reasonId : undefined}
    >
      このスタイルにする
    </Button>
  )
  return primary ? button : (
    <span id={STYLE_CHOOSE_ACTION_ID} tabIndex={unavailableReason ? -1 : undefined}>
      {button}
    </span>
  )
}
