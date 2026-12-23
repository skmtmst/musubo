'use client'
import { normalizeActionLabel } from './action-words'

import type { ComponentProps, ReactNode, Ref } from 'react'
import { FOLDER_SELECT_COLORS } from '@line-crm/shared'
import { useId } from 'react'
import { Folder } from 'lucide-react'
import Dialog from './dialog'
import Button from './button'
import { TextField } from './text-field'
import { Field } from './form-controls'
import FolderColorButton, { type FolderColorOption } from './folder-color-button'
import { isImeComposing } from './ime'
import { SaveErrorField } from './save-form-errors'
import styles from './folder-editor-dialog.module.css'
import Notice from '@/components/shared/notice'

export interface FolderNameColorFieldsProps {
  name: string
  nameError?: string
  nameRef?: Ref<HTMLInputElement>
  onNameChange: (name: string) => void
  color?: string | null
  onColorChange?: (color: string | null) => void
  /** 名前しか保存できないフォルダでは色の欄を出さない。 */
  showColor?: boolean
  colorAppearance?: 'button' | 'palette'
  /** 空欄の検査を呼出元が行う場合だけ、確定とEnterをそのまま渡す。 */
  allowEmptyConfirm?: boolean
  colors?: ReadonlyArray<FolderColorOption>
  allowClear?: boolean
  disabled?: boolean
  nameId?: string
  nameLabel?: string
  placeholder?: string
  maxLength?: number
  onSubmit?: () => void
}

/** 窓は名前・字数・常設の色。直接使う欄の既存の横並びは保つ。 */
export function FolderNameColorFields({ name, nameError, nameRef, onNameChange, color = null, onColorChange, showColor = true, colorAppearance = 'button', allowEmptyConfirm = false, colors, allowClear, disabled, nameId, nameLabel = 'フォルダ名', placeholder = '例：購入', maxLength = 100, onSubmit }: FolderNameColorFieldsProps) {
  const generatedId = useId()
  const id = nameId ?? generatedId
  return <div className={styles.row} data-folder-name-color="" data-color-layout={showColor && onColorChange ? colorAppearance : 'none'}>
    <div className={styles.name}>
      <Field label={nameLabel} htmlFor={id} error={nameError} required>
      <SaveErrorField names={["name", "folderName"]}><TextField ref={nameRef} id={id} invalid={Boolean(nameError)} value={name} onChange={(event) => onNameChange(event.target.value)} autoFocus
        placeholder={placeholder} maxLength={maxLength} disabled={disabled}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isImeComposing(event) && (name.trim() || allowEmptyConfirm) && !disabled) { event.preventDefault(); onSubmit?.() }
        }} /></SaveErrorField>
      </Field>
    </div>
    {showColor && onColorChange ? <div className={styles.color}>
      <span className={styles.label}>{colorAppearance === 'palette' ? 'フォルダの色' : '色'}</span>
      {/* E21：色の板は上へ開く（下へ開くと窓の下帯［やめる／追加する］に被る）。 */}
      <FolderColorButton value={color} onChange={onColorChange} colors={colors} appearance={colorAppearance} allowClear={colorAppearance === 'palette' ? false : allowClear} disabled={disabled} dropUp />
    </div> : null}
  </div>
}

type Props = Omit<FolderNameColorFieldsProps, 'nameError'> & Pick<ComponentProps<typeof Dialog>, 'open' | 'title' | 'description' | 'busy' | 'error' | 'onCancel' | 'onConfirm' | 'confirmLabel' | 'cancelLabel' | 'confirmDisabled' | 'designNode' | 'designTop' | 'initialFocusId'> & {
  /**
   * 同じ名前のときに名前の欄の下に出す文。無ければ undefined を渡す。
   * 渡し忘れると同じ名前の失敗が下の知らせに出て欄が赤くならないので、必ず渡す形にする。
   */
  nameError: string | undefined
  children?: ReactNode
  footer?: ReactNode
  confirmIcon?: ReactNode
  confirmTitle?: string
  confirmLockedReason?: string
}

/**  の低い窓。保存先やエラー処理は画面が持ち、形はここに集約する。 */
export default function FolderEditorDialog({ name, nameError, nameRef, onNameChange, color, onColorChange, showColor = true, colorAppearance = 'palette', allowEmptyConfirm = false, colors = FOLDER_SELECT_COLORS, allowClear, disabled, nameId, nameLabel, placeholder, maxLength, children, footer, confirmIcon, confirmTitle, confirmLockedReason, confirmLabel = 'フォルダを追加', cancelLabel = 'キャンセル', onConfirm, busy, confirmDisabled, error, ...dialog }: Props) {
  /*
   * 失敗の知らせは窓の本文の中（名前と色の下）に置く。窓の下の帯（やめる・保存する）とは本文の余白で離れ、
   * 知らせが増えたぶん窓が下へ伸びる（2026-10-09 オーナー：知らせがボタンに重なっていた）。
   */
  return <Dialog {...dialog} title={normalizeActionLabel(dialog.title)} headerIcon={<Folder />} busy={busy} designWidth={560} designHeaderPadding="24px 24px 0"
    footer={<div className={styles.footer} data-dialog-actions>{footer ?? <>
      <Button type="button" data-dialog-action="secondary" data-overlay-close onClick={dialog.onCancel} disabled={busy}>{cancelLabel}</Button>
      <Button type="button" variant="primary" onClick={onConfirm} title={confirmTitle} lockedReason={confirmLockedReason}
        disabled={busy || confirmDisabled || (!allowEmptyConfirm && !name.trim())} busy={busy}>{confirmIcon}{confirmLabel}</Button>
    </>}</div>}>
    <div className={styles.body}>
      {children}
      <FolderNameColorFields name={name} nameError={nameError} nameRef={nameRef} onNameChange={onNameChange} color={color} onColorChange={onColorChange} showColor={showColor} colorAppearance={colorAppearance} allowEmptyConfirm={allowEmptyConfirm}
        colors={colors} allowClear={allowClear} disabled={disabled || busy} nameId={nameId} nameLabel={nameLabel}
        placeholder={placeholder} maxLength={maxLength} onSubmit={confirmDisabled || confirmLockedReason ? undefined : onConfirm} />
      {error ? <Notice className={styles.error} tone="danger" role="alert" data-folder-dialog-error="">
        {error}
      </Notice> : null}
    </div>
  </Dialog>
}
