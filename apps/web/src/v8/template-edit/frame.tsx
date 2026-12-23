'use client'

/*
 * テンプレートの作る・編集の外枠。作る型（CreatePage）と同じ板の頭・左右の列・
 * 下の帯を、型の部品（PageFrame・PageHeading）と型の CSS で組む。
 * 型に無いのは1つだけ：頭のすぐ下の「帯の段」（競合の帯）。
 */
import { useState, type ReactNode } from 'react'
import { PreviewFirst } from '@/components/templates/preview-first'
import { Check } from 'lucide-react'
import Drawer from '@/components/shared/drawer'
import HelpTip from '@/components/shared/help-tip'
import StatusBadge from '@/components/shared/status-badge'
import Button from '@/components/shared/button'
import type { TemplateEditHost } from './host'
import { CreateDialog } from '@/components/templates/create-dialog'
import { PageFrame, PageHeading } from '@/components/templates/page-frame'
import PreviewLauncher from '@/components/templates/preview-launcher'
import { PreviewAside } from '@/components/templates/preview-visibility'
import tpl from '@/components/templates/page-templates.module.css'
import StickyBar from '@/components/shared/sticky-bar'
import styles from './edit.module.css'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { ToggleField } from '@/components/shared/toggle'

/** ［保存して公開］の手前の一言。公開は版の切替で、友だちへの送信はしない。 */
export function TemplatePublishNote() {
  return <p className={styles.publishNote}>公開しても、この操作では友だちに送信しません</p>
}

export function TemplateEditFrame({
  boardId,
  title,
  description,
  band,
  children,
  side,
  preview,
  footerActions,
  footerInfo,
  status,
  composerHost,
  onComposerInsert,
  inputReason,
  missingInput,
  window: inWindow,
}: {
  /** 渡すと、一覧の上に開く窓（幅960）で出す。中身と下の帯の操作は同じ。吹き出しの編集（composerHost）では使わない。 */
  window?: { onClose: () => void; busy?: boolean; initialFocusId?: string }
  /** 必須入力が空の時だけ渡す。形式・長さの検査は各画面の保存時に保つ。 */
  inputReason?: string | null
  /**
   * 押せる保存。渡すと吹き出しの引き出しの［この吹き出しに入れる］を入力不足でも押せる形にし、
   * 押すと入れずに `onPress`（足りない欄を赤くして最初の欄へ移す）を呼んで「保存できません。〜」を出す（共通 Button の missingInput）。
   */
  missingInput?: { reason?: string | null; onPress: () => void }
  onComposerInsert?: (alsoSave: boolean) => void
  composerHost?: TemplateEditHost
  boardId: string
  title: string
  description: ReactNode
  band?: ReactNode
  children: ReactNode
  side: ReactNode | ((inDialog: boolean) => ReactNode)
  preview?: ReactNode | ((inDialog: boolean) => ReactNode)
  /** 閲覧のみでは渡さない（押せない操作は置かない）。 */
  footerActions?: ReactNode
  /** 操作の手前に添える読むだけの一言（下の帯の左）。 */
  footerInfo?: ReactNode
  /** 下の帯の左の文（下書きの自動保存の状態）。 */
  status?: ReactNode
}) {
  const [alsoSave, setAlsoSave] = useState(false)
  const canSaveTemplate = composerHost?.composer?.canSaveTemplate !== false
  const composerScope = composerHost?.composer
    ? `${composerHost.composer.accountId ?? ''}:${composerHost.composer.index}:${canSaveTemplate}`
    : ''
  const [seenComposerScope, setSeenComposerScope] = useState(composerScope)
  if (seenComposerScope !== composerScope) {
    setSeenComposerScope(composerScope)
    setAlsoSave(false)
  }
  const effectiveAlsoSave = canSaveTemplate && alsoSave
  const content = (inDialog: boolean) => <PreviewFirst preview={typeof preview === 'function' ? preview(inDialog) : preview}>{typeof side === 'function' ? side(inDialog) : side}</PreviewFirst>
  const hasPreview = Boolean(preview || side)
  const sideContent = content(false)
  const dialogContent = content(true)
  if (composerHost?.composer) return <Drawer open dirty={false} width="composer" viewportInset heightMode="viewport" title={title} titleAccessory={<span className={styles.composerTitleAccessories}><HelpTip label="この画面の使い方">テンプレートと同じ編集画面です。作ったものをこの吹き出しに入れます。</HelpTip><StatusBadge tone="neutral" dot={false}>{`吹き出し ${composerHost.composer.index + 1} に入ります`}</StatusBadge></span>} onClose={composerHost.onCancel} busy={composerHost.busy} footer={<div className={styles.composerFooter}>
    {canSaveTemplate ? <span className={styles.composerTitleAccessories}><SaveErrorField names={["alsoSave","also_save"]}><ToggleField singleLine title="テンプレートとしても保存する" disabled={composerHost.busy} checked={effectiveAlsoSave} onChange={setAlsoSave}>テンプレートとしても保存する</ToggleField></SaveErrorField><HelpTip label="テンプレートとしても保存する">入れた中身をテンプレートの一覧にも残します。ほかの配信でも呼び出せます。</HelpTip></span> : <span />}
    <span className={styles.composerFooterActions} data-incomplete={(!missingInput && Boolean(inputReason)) || undefined}><Button disabled={composerHost.busy} onClick={composerHost.onCancel}>キャンセル</Button><Button variant="primary" disabled={composerHost.busy || (!missingInput && Boolean(inputReason))} disabledReason={missingInput ? undefined : inputReason} missingInput={missingInput} busy={composerHost.busy} onClick={() => { if (composerHost.busy || (!missingInput && Boolean(inputReason))) return; onComposerInsert?.(effectiveAlsoSave) }}><Check size={16} aria-hidden="true" />この吹き出しに入れる</Button></span>
  </div>}><div className={styles.composerSplit}><div className={styles.composerContent}>{band}{children}</div><aside className={styles.composerSide}>{sideContent}</aside></div></Drawer>
  if (inWindow) return (
    <CreateDialog title={title} help={description} notice={band} preview={preview || side ? content : undefined} previewLabel="届き方" boardId={boardId} busy={inWindow.busy} initialFocusId={inWindow.initialFocusId}
      footerLead={footerInfo} footerActions={footerActions ?? <Button onClick={inWindow.onClose}>閉じる</Button>} onClose={inWindow.onClose}>
      {children}
    </CreateDialog>
  )
  return (
    <PageFrame kind="create" boardId={boardId} hasFooter={Boolean(footerActions)}>
      {/* 板の頭に戻る（← テンプレートへ）は置かない。戻るのは上の帯のパンくずと下の帯の［キャンセル］（オーナー 2026-10-08）。 */}
      <PageHeading
        title={title}
        help={description}
      />
      {band ? <div className={styles.bandRow}>{band}</div> : null}
      {hasPreview ? <div className={tpl.asideToggle}><PreviewLauncher label="プレビューを見る">{dialogContent}</PreviewLauncher></div> : null}
      <div className={tpl.split} data-template-region="body">
        <div className={tpl.createContent} data-template-region="content">{children}</div>
        {hasPreview ? <PreviewAside className={styles.side} contentClassName={styles.sideContent} data-template-region="preview" data-preview-narrow="hidden">{sideContent}</PreviewAside> : null}
      </div>
      {footerActions ? (
        <div className={tpl.footer} data-template-region="footer"><StickyBar actions={footerActions} status={status} info={footerInfo} /></div>
      ) : null}
    </PageFrame>
  )
}
