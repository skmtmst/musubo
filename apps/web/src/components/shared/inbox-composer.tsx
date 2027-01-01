import React, { forwardRef, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react'
import { Tabs } from './tabs'
import Button, { type ButtonProps } from './button'
import InsertTextField, { type InsertTextFieldHandle, type InsertTextFieldProps } from './insert-text-field'
import './inbox-composer-tokens.css'
import styles from './inbox-composer.module.css'

type PartProps = HTMLAttributes<HTMLDivElement>
/**
 * 返信の上の道具の段。文字つきのボタンが段の幅に入らない時だけ、アイコンだけに畳む。
 * 幅の数字で決めず、文字を出した形で測って決める（道具が増えても畳む幅を直さずに済む）。
 * 畳んでも、道具の名前を読み上げ用の文字と共通の吹き出し（data-name-tip）に残す。
 */
export function InboxComposerTools(props: PartProps) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tools = ref.current
    if (!tools) return
    const measure = () => {
      const compact = tools.hasAttribute('data-tools-compact')
      if (compact) tools.removeAttribute('data-tools-compact')
      const overflow = tools.scrollWidth > tools.clientWidth + 1
      if (overflow) tools.setAttribute('data-tools-compact', '')
    }
    measure()
    if (!window.ResizeObserver) return
    let frame = 0
    const queue = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure) }
    const resize = new ResizeObserver(queue)
    resize.observe(tools)
    const mutations = new MutationObserver(queue)
    mutations.observe(tools, { childList: true, subtree: true, characterData: true })
    void document.fonts?.ready.then(measure)
    return () => { cancelAnimationFrame(frame); resize.disconnect(); mutations.disconnect() }
  }, [])
  return <div {...props} ref={ref} data-inbox-composer-tools="" className={styles.tools} />
}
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
    <Button {...props} data-name-tip={fallbackTitle} title={props.title ?? fallbackTitle} variant="secondary" size="inbox-tool" className={styles.tool}>
      {wrapToolChildren(props.children)}
    </Button>
  )
}
