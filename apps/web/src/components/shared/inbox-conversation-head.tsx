'use client'

/*
 * ★V8 会話の頭（ XqSvX「会話の頭」）。LINE の会話もメールの会話も同じ形にする
 * （オーナー指摘：メールと LINE で頭の形がばらばら）。
 *
 *   顔28・名前15/600・その下に補足（LINE・2時間前／メール・件名）
 *   右に 👤 担当の名前 ⌄・☆（LINE だけ）・● 対応状況 ⌄・🔍（LINE だけ）
 *   右の欄（お客さまの情報）の出し入れは頭に置かず、会話の右端のつまみ（InboxPanelGrip）で行う。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, MoreHorizontal, Search, Star } from 'lucide-react'
import type { OperatorOption } from '@/components/chats/inbox-dropdown'
import Avatar from '@/components/shared/avatar'
import IconButton from './icon-button'
import ActionMenu from './action-menu'
import { HeadOperatorMenu, HeadStatusMenu, type HeadStatus } from './inbox-head-menus'
import './inbox-conversation-head-tokens.css'
import styles from './inbox-conversation-head.module.css'

export default function ConversationHead({
  name,
  pictureUrl,
  sub,
  subTitle,
  onBack,
  attention,
  operator,
  status,
  search,
  extra,
}: {
  name: string
  pictureUrl?: string | null
  /** 名前の下の1行（LINE・2時間前／メール・件名） */
  sub: string
  subTitle?: string
  /** 狭い幅で一覧へ戻る */
  onBack?: () => void
  attention?: { on: boolean; saving: boolean; onToggle: () => void; lockedReason?: string; disabled?: boolean }
  operator?: { value: string; operators: OperatorOption[]; onChange: (next: string) => void }
  status?: { value: HeadStatus; onChange: (next: HeadStatus) => void }
  search?: { open: boolean; onToggle: () => void }
  /** 頭の右端の前に足すもの（あれば） */
  extra?: ReactNode
}) {
  const [width, setWidth] = useState(1000)
  const [moreOpen, setMoreOpen] = useState(false)
  const [operatorIconOnly, setOperatorIconOnly] = useState(false)
  const [whoMin, setWhoMin] = useState<number | null>(null)
  const whoRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)
  const operatorRef = useRef<HTMLSpanElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!headRef.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(headRef.current)
    return () => observer.disconnect()
  }, [])
  /*
   * 担当の欄は、名前の欄がまず「名前の長さ（ただし who-basis まで）」を取った残りに入る。残りが下限（op-min）より
   * 狭いなら人の印だけにする。下限は「印＋3文字＋…＋矢印」なので、1文字だけ残る形にならない。
   * 担当の欄の外の道具（対応状況・🔍・…）の幅は形を変えても同じなので、行き来しない。
   */
  useLayoutEffect(() => {
    const head = headRef.current
    const tools = toolsRef.current
    const op = operatorRef.current
    if (!head || !tools || !op) return
    const style = getComputedStyle(head)
    const px = (value: string, fallback: number) => { const n = parseFloat(value); return Number.isFinite(n) ? n : fallback }
    const inner = head.clientWidth - px(style.paddingLeft, 0) - px(style.paddingRight, 0)
    if (inner <= 0) return
    const others = tools.getBoundingClientRect().width - op.getBoundingClientRect().width
    const who = whoRef.current
    const text = textRef.current
    const textNeed = text ? Math.max(...Array.from(text.children).map((child) => child.scrollWidth), 0) : 0
    const whoNeed = who && text ? who.getBoundingClientRect().width - text.getBoundingClientRect().width + textNeed : Infinity
    const need = Math.ceil(Math.min(px(style.getPropertyValue('--tpl-inbox-chead-who-basis'), 220), whoNeed))
    // 狭い幅でも頭からはみ出さないよう、名前の下限は「印だけの担当」を置いた残りまで。
    setWhoMin(Math.max(0, Math.min(need, inner - px(style.columnGap, 8) * 2 - others - px(style.getPropertyValue('--tpl-inbox-chead-ctl'), 36))))
    const available = inner - px(style.columnGap, 8) - need - others
    setOperatorIconOnly(available < px(style.getPropertyValue('--tpl-inbox-chead-op-min'), 112))
  }, [width, name, sub, operator?.value, status?.value])
  const foldAttention = width < 450
  return (
    <div ref={headRef} className={styles.chead} data-inbox-v8="conversation-head">
      <div ref={whoRef} className={styles.cheadWho} style={whoMin === null ? undefined : { minWidth: whoMin }}>
        {onBack ? (
          <button type="button" className={`${styles.cheadBack} lg:hidden`} aria-label="戻る" onClick={onBack}>
            <ChevronLeft aria-hidden="true" />
          </button>
        ) : null}
        {/* 顔は共通の Avatar（一覧の行と同じ色・頭文字の決まり）。 */}
        <Avatar name={name} src={pictureUrl} size={28} />
        <div ref={textRef} className={styles.cheadText}>
          <span className={styles.cheadName} title={name}>{name}</span>
          <p className={styles.cheadSub} title={subTitle ?? sub}>{sub}</p>
        </div>
      </div>
      <div ref={toolsRef} className={styles.cheadTools}>
        {operator ? <span ref={operatorRef} className={styles.cheadOperator} data-icon-only={operatorIconOnly || undefined}><HeadOperatorMenu iconOnly={operatorIconOnly} value={operator.value} operators={operator.operators} onChange={operator.onChange} /></span> : null}
        {attention && !foldAttention ? (
          <IconButton
            variant="plain"
            data-part="attention-star"
            aria-label={attention.on ? '注目から外す' : '注目にする'}
            title={attention.on ? '注目から外す' : '注目にする'}
            pressed={attention.on}
            disabled={attention.saving || attention.disabled}
            lockedReason={attention.lockedReason}
            onClick={attention.onToggle}
          >
            <Star aria-hidden="true" />
          </IconButton>
        ) : null}
        {status ? <HeadStatusMenu value={status.value} onChange={status.onChange} /> : null}
        {extra}
        {search || (attention && foldAttention) ? <span className={styles.cheadIcons}>
        {search ? <IconButton variant="plain" aria-label="会話の中を探す" title="検索" aria-expanded={search.open} onClick={search.onToggle}><Search aria-hidden="true" /></IconButton> : null}
        {attention && foldAttention ? <><IconButton ref={moreRef} variant="plain" aria-label="その他の操作" aria-expanded={moreOpen} onClick={() => setMoreOpen(now => !now)}><MoreHorizontal aria-hidden="true" /></IconButton><ActionMenu open={moreOpen} anchorRef={moreRef} ariaLabel="その他の操作" onClose={() => setMoreOpen(false)} items={[{ id: 'attention', label: attention.on ? '注目から外す' : '注目にする', disabled: attention.saving || attention.disabled, lockedReason: attention.lockedReason, onSelect: () => { setMoreOpen(false); attention.onToggle() } }]} /></> : null}
        </span> : null}
      </div>

    </div>
  )
}
