import type { ReactNode } from 'react'
import { permissionLockControlClass, usePermissionLockTip } from '@/components/shared/permission-lock-tip'
import formStyles from '../new/v8-create-form.module.css'

/** 選択カードの寸法を保ち、共通の権限ロックを付ける。 */
export default function EarningStatusChoice({ selected, disabled, lockedReason, onSelect, children }: {
  selected: boolean
  disabled: boolean
  lockedReason?: string
  onSelect: () => void
  children: ReactNode
}) {
  const lock = usePermissionLockTip<HTMLButtonElement>(lockedReason)
  return <>
    <button
      ref={lock.ref}
      type="button"
      className={[formStyles.choice, lockedReason ? permissionLockControlClass : ''].filter(Boolean).join(' ')}
      aria-pressed={selected}
      data-selected={selected}
      disabled={disabled}
      onClick={() => { if (!disabled && !lockedReason) onSelect() }}
      {...lock.handlers}
    >{children}</button>
    {lock.node}
  </>
}
