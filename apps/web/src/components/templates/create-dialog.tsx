'use client'

import { useEffect, useId, useState, type ReactNode } from 'react'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import HelpTip from '@/components/shared/help-tip'
import PreviewLauncher from './preview-launcher'
import { PreviewAside, PreviewShowButton } from './preview-visibility'
import styles from './create-dialog.module.css'

export interface CreateDialogProps {
  title: string
  /** 題の横の「？」に入れる説明。 */
  help?: ReactNode
  /** 段の印（Steps）。入力のスクロールから独立して窓の上に置く。 */
  steps?: ReactNode
  stepKey?: string | number
  /** 入力欄と右の列の両方にまたがる帯（同時編集の知らせなど）。 */
  notice?: ReactNode
  /** 右の列（LINEでの見え方など）。狭い画面では［プレビューを見る］で開く。 */
  preview?: ReactNode | ((inDialog: boolean) => ReactNode)
  previewLabel?: string
  /** 下の帯の左に置く操作（下書きを保存など）。 */
  footerLead?: ReactNode
  footerActions: ReactNode
  busy?: boolean
  /** 開いたときに最初に入る欄。渡さなければ窓の決まりのまま。 */
  initialFocusId?: string
  boardId?: string
  onClose: () => void
  children: ReactNode
}

/**
 * 作る手順を、一覧の上に開く窓（幅960）で出す型。
 * 左の入力欄だけが縦に流れ、題・段の印・右の列・下の帯は動かない。
 */
export function CreateDialog({ title, help, steps, stepKey, notice, preview, previewLabel = 'LINEでの見え方', footerLead, footerActions, busy, initialFocusId, boardId, onClose, children }: CreateDialogProps) {
  const contentId = useId()
  // 窓の中身は窓が開いてから描かれるので、要素が入ったときに後ろを止める。
  const [flow, setFlow] = useState<HTMLDivElement | null>(null)
  /*
   * 一覧の上に開く窓なので、後ろの画面は押せず読み上げにも出さない（inert）。
   * 後ろの画面が描き直されても付け直す。窓から開く別の窓と、知らせ（aria-live）は対象外。
   */
  useEffect(() => {
    if (!flow) return
    let host: Element | null = flow
    while (host && host.parentElement !== document.body) host = host.parentElement
    if (!host) return
    // 別の窓の覆い（直下に窓）と、知らせの置き場（aria-live）は対象外。
    const keep = (child: Element) => child.matches('[aria-live]') || Boolean(child.querySelector(":scope > [role='dialog'], :scope > [role='alertdialog']"))
    const marked = new Set<Element>()
    const apply = () => {
      for (const child of Array.from(document.body.children)) {
        if (child === host || keep(child)) continue
        if (marked.has(child)) { if (!child.hasAttribute('inert')) child.setAttribute('inert', ''); continue }
        if (child.hasAttribute('inert')) continue
        child.setAttribute('inert', '')
        marked.add(child)
      }
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.body, { childList: true, attributes: true, subtree: true, attributeFilter: ['inert'] })
    return () => {
      observer.disconnect()
      for (const child of marked) child.removeAttribute('inert')
    }
  }, [flow])
  const aside = typeof preview === 'function' ? preview(false) : preview
  const dialogPreview = typeof preview === 'function' ? preview(true) : preview
  return <Dialog
    open title={title} headerIcon={false} dirty={false} busy={busy}
    titleHelp={help ? <HelpTip label={`${title}の説明`}>{help}</HelpTip> : undefined}
    headerAction={preview ? <PreviewShowButton /> : undefined}
    designWidth={960} designMinHeight={680} designNode={boardId} designContentPadding="0"
    steps={steps} stepKey={stepKey} initialFocusId={initialFocusId ?? contentId}
    onCancel={onClose}
    footer={<DialogActions leadingAction={footerLead}>{footerActions}</DialogActions>}
  >
    <div ref={setFlow} className={styles.flow} data-create-dialog>
      {notice ? <div className={styles.notice} data-template-region="notice">{notice}</div> : null}
      {preview ? <div className={styles.launcher}><PreviewLauncher label="プレビューを見る" title={previewLabel}>{dialogPreview}</PreviewLauncher></div> : null}
      <div className={styles.split} data-template-region="body">
        {/* 開いたときの入り先にするだけの入れ物。輪郭は出さない（中の欄は自分の輪郭を出す）。 */}
        <div id={contentId} tabIndex={-1} style={{ outline: 'none' }} className={styles.content} data-template-region="content">{children}</div>
        {preview ? <PreviewAside data-phone-preview-boundary aria-label={previewLabel} className={styles.preview} contentClassName={styles.previewContent} data-template-region="preview">{aside}</PreviewAside> : null}
      </div>
    </div>
  </Dialog>
}
