import React, { forwardRef, type HTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react'
import { Tabs } from './tabs'
import Button, { type ButtonProps } from './button'
import InsertTextField, { type InsertTextFieldHandle, type InsertTextFieldProps } from './insert-text-field'
import './inbox-composer-tokens.css'
import styles from './inbox-composer.module.css'

type PartProps = HTMLAttributes<HTMLDivElement>
export function InboxComposerTools(props: PartProps) { return <div {...props} className={styles.tools} /> }
export function InboxInputBox({ mode = 'reply', ...props }: PartProps & { mode?: 'reply' | 'memo'; ref?: Ref<HTMLDivElement> }) { return <div {...props} data-input-field data-composer-mode={mode} className={styles.input} /> }
export function InboxComposerModeSwitch({ memo, disabled, onChange }: { memo: boolean; disabled?: boolean; onChange: (memo: boolean) => void }) {
  return <div className={styles.modeSwitch}><Tabs size="compact" label="入力の用途" items={[
    { id: 'inbox-compose-reply-tab', controls: 'inbox-compose-reply', label: 'お客さまへ返信', current: !memo, disabled, onClick: () => onChange(false) },
    { id: 'inbox-compose-memo-tab', controls: 'inbox-compose-memo', label: '社内メモ', current: memo, disabled, onClick: () => onChange(true) },
  ]} /></div>
}
export function InboxComposerPanel(props: PartProps) { return <div {...props} className={styles.panel} /> }
export function InboxComposerModeLabel(props: HTMLAttributes<HTMLHeadingElement>) { return <h2 {...props} className={styles.modeLabel} /> }
export function InboxDraftArea(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) { return <textarea {...props} className={styles.draft} /> }
/**
 * 差し込みを札で見せる返信の文。保存・送信の値は {{…}} の文字のまま。
 * 線と輪は外枠（InboxInputBox）が持ち、高さは文に合わせて上限まで伸び、超えた分は中でスクロールする。
 */
export const InboxDraftEditor = forwardRef<InsertTextFieldHandle, Omit<InsertTextFieldProps, 'className' | 'compact' | 'editorSize' | 'rows'>>(function InboxDraftEditor(props, ref) {
  return <InsertTextField {...props} ref={ref} className={styles.draftEditor} />
})
export function InboxDraftCount(props: HTMLAttributes<HTMLParagraphElement>) { return <p {...props} className={styles.count} /> }
export function InboxComposerBottom(props: PartProps) { return <div {...props} className={styles.bottom} /> }
export function InboxComposerActions(props: HTMLAttributes<HTMLSpanElement>) { return <span {...props} className={styles.actions} /> }

function extractPlainLabel(children: ReactNode): string {
  const parts: string[] = []
  React.Children.forEach(children, (child) => {
    if (typeof child === 'string' || typeof child === 'number') parts.push(String(child))
  })
  return parts.join('').trim()
}

function wrapToolChildren(children: ReactNode): ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child === 'string' && child.trim().length > 0) {
      return <span className={styles.toolLabel}>{child}</span>
    }
    if (typeof child === 'number') {
      return <span className={styles.toolLabel}>{child}</span>
    }
    return child
  })
}

export function InboxToolButton(props: ButtonProps) {
  const labelText = extractPlainLabel(props.children)
  const fallbackTitle = !props.lockedReason && labelText ? labelText : undefined
  return (
    <Button {...props} title={props.title ?? fallbackTitle} variant="secondary" size="inbox-tool" className={styles.tool}>
      {wrapToolChildren(props.children)}
    </Button>
  )
}
