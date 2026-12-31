'use client'
import { useEffect, useRef, type ReactNode } from 'react'
import { formInputSnapshot, useFormInputDirty } from './form-input-dirty'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'

/** 画面のキャンセルだけを捉え、子の入力も含めて離脱を確認する。 */
function FormCancelCapture() {
  const marker = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const frame = marker.current?.closest?.('[data-page-template]')
    let replaying = false
    const onClick = (event: MouseEvent) => {
      if (replaying) return
      const button = (event.target as Element)?.closest?.('button')
      if (!button || !frame?.contains(button) || button.closest('[role="dialog"], [role="alertdialog"]')) return
      if (button.dataset.overlayClose === 'false') return
      const text = button.textContent?.trim() ?? ''
      const inFooter = Boolean(button.closest('[data-template-region="footer"], [data-shared-part="sticky-bar"]'))
      const isLeaveButton = /^(キャンセル|閉じる)$/.test(text) || (inFooter && /^(やめる|一覧へ戻る|一覧に戻る|.+一覧へ戻る|.+一覧に戻る)$/.test(text))
      if (!isLeaveButton) return
      event.preventDefault(); event.stopPropagation()
      requestUnsavedAction(() => { replaying = true; try { button.click() } finally { replaying = false } })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])
  return <span ref={marker} hidden />
}

/** 型に渡された未保存状態を、全画面共通の離脱確認へつなぐ。 */
export function FormLeaveGuard({ dirty, busy, capture = true }: { dirty: boolean; busy?: boolean; capture?: boolean }) {
  const guard = useUnsavedGuard({ dirty, busy })
  return <>{capture ? <FormCancelCapture /> : null}<UnsavedLeaveDialog open={guard.leaveTarget !== null} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} busy={busy} /></>
}

/** 初期値の読み込みでは警告せず、利用者が入力を変えたページだけを守る。 */
export function AutoFormLeaveGuard({ busy, dirtyNotice, cleanNotice }: { busy?: boolean; dirtyNotice?: ReactNode; cleanNotice?: ReactNode }) {
  const input = useFormInputDirty(true)
  const savingSnapshot = useRef<string | null>(null)
  useEffect(() => {
    const frame = input.ref.current
    if (!frame) return
    const change = () => input.onInputChange()
    const click = (event: Event) => {
      const target = event.target as Element
      if (target.closest('[role="dialog"],[role="alertdialog"]')) return
      if (target.closest('[aria-haspopup="listbox"],[role="switch"],[role="checkbox"],[role="radio"],[role="tab"],button[aria-pressed]')) input.onInputChange()
      const button = target.closest('button')
      if (button) {
        const text = button.textContent?.trim() ?? ''
        const inFooter = Boolean(button.closest('[data-template-region="footer"], [data-shared-part="sticky-bar"]'))
        const isSaveAction = inFooter
          ? /保存|作る|作成|公開|更新|登録|適用|追加|確定|送信|複製/.test(text)
          : /保存|作る|作成|公開|更新|登録/.test(text)
        if (isSaveAction) savingSnapshot.current = formInputSnapshot(frame)
      }
    }
    const portalOptionClick = (event: Event) => {
      const target = event.target as Element | null
      if (target?.closest?.('[role="option"]')) input.onInputChange()
    }
    const portalOptionKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      const target = event.target as Element | null
      if (target?.closest?.('[role="option"]')) input.onInputChange()
    }
    const saved = () => {
      if (savingSnapshot.current !== null) { input.resetBaseline(savingSnapshot.current); savingSnapshot.current = null }
    }
    frame.addEventListener('change', change, true)
    frame.addEventListener('input', change, true)
    frame.addEventListener('click', click, true)
    document.addEventListener('click', portalOptionClick, true)
    document.addEventListener('keydown', portalOptionKey, true)
    window.addEventListener('lh:form-saved', saved)
    return () => {
      frame.removeEventListener('change', change, true)
      frame.removeEventListener('input', change, true)
      frame.removeEventListener('click', click, true)
      document.removeEventListener('click', portalOptionClick, true)
      document.removeEventListener('keydown', portalOptionKey, true)
      window.removeEventListener('lh:form-saved', saved)
    }
  })
  return <>{input.dirty ? dirtyNotice : cleanNotice}<span hidden ref={(element) => { input.ref.current = element?.closest<HTMLElement>('[data-page-template],[data-create-variant]') ?? null }} /><FormCancelCapture />{input.dirty ? <FormLeaveGuard dirty busy={busy} capture={false} /> : null}</>
}
