'use client'

import { selectableAccountStyles, type AccountStyle } from '@line-crm/shared'
import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import { DialogActions } from '@/components/shared/dialog'
import Card from '@/components/shared/card'
import SegmentedControl from '@/components/shared/segmented'
import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import { PREPARING_WORD } from '@/components/shared/preparing-dialog'
import StyleDemoPages from './style-demo-pages'
import StyleChooseAction from './style-choose-action'
import StyleChoiceVideo from './style-choice-video'
import { STYLE_EXPERIENCE_SCRIPT } from './style-experience-player'
import styles from './style-choice-step.module.css'

/*
 * スタイルを選ぶ画面（SPEC-11・SPEC-12 の共通節 S）。はじめの質問の 1 問目と登録の画面の④が同じ物を読む。
 * 上の切り替えは「見る」スタイルを変えるだけで、選ぶのは［このスタイルにする］。保存は呼ぶ側の［次へ］だけ。
 * 見るのと選ぶのを分けるのは、見本を見ている途中に選んだつもりのないスタイルで保存しないため。
 */

/** 初回の焦点を上部へ置き、スタイルの切り替えを見える位置に保つ。 */
export const STYLE_CHOICE_START_ID = 'style-choice-can'
/** 上の切り替え（見るスタイル）の外枠。 */
export const STYLE_SWITCHER_ID = 'style-choice-switcher'

export const STYLE_CHOICE_ORDER: readonly AccountStyle[] = STYLE_EXPERIENCE_SCRIPT.order

/** つなぎ先が検証環境の時だけ、準備中の使い方も選べる。本番は承認済みの物だけ。 */
export const styleReadyFor = (apiUrl: string | undefined) => selectableAccountStyles(apiUrl === 'https://stg-api.musubo.jp' ? 'staging' : undefined)

/** 選べるスタイル。ほかのスタイルは見られるが選べない。 */
export const STYLE_READY: readonly AccountStyle[] = styleReadyFor(process.env.NEXT_PUBLIC_API_URL)

/** 選べないスタイルの［このスタイルにする］に添える理由。 */
export const STYLE_NOT_READY_REASON = `このスタイルは${PREPARING_WORD}です`

/** 選べない理由の 1 行の id。窓の下の帯と本文の操作の帯で同じ文を指す。 */
export const STYLE_NOT_READY_REASON_ID = 'style-choice-not-ready'

/** 選べないスタイルの理由。操作の帯の下に 1 行で出し、［このスタイルにする］から指す。 */
export function styleNotReadyNote(unavailable: boolean) {
  return unavailable ? <span id={STYLE_NOT_READY_REASON_ID}>{STYLE_NOT_READY_REASON}</span> : undefined
}

/** 選べるスタイル。今のスタイルは作り込みの途中でもそのまま選んでおけるよう、選べる側に入れる。 */
export function choosableStyles(current: AccountStyle | null): readonly AccountStyle[] {
  return current && !STYLE_READY.includes(current) ? [...STYLE_READY, current] : STYLE_READY
}

/** 最初に見せるスタイル。保存済みならそれ、まだなら飲食店。 */
export function initialViewingStyle(saved: { style: AccountStyle; styleSelected: boolean }): AccountStyle {
  return saved.styleSelected ? saved.style : 'restaurant'
}

export type StyleChoiceStepProps = {
  accountName?: string
  accountLabel?: string
  viewing: AccountStyle
  onView: (style: AccountStyle) => void
  chosen: AccountStyle | null
  onChoose: (style: AccountStyle) => void
  disabled?: boolean
  switcher?: 'inline' | 'external'
  detail?: boolean
  onDetailChange?: (detail: boolean) => void
  demoPage?: number
  onDemoPage?: (page: number) => void
  /** 選べるスタイル。渡さないときは全部選べる。 */
  choosable?: readonly AccountStyle[]
  /** 保存済みの今のスタイル。見ているときに「今のスタイル」の札を出す。 */
  current?: AccountStyle | null
  /** 選ばずに保存を押した時、選択確定の［このスタイルにする］へ赤枠を出す。 */
  chooseInvalid?: boolean
}

/** 窓の固定された帯でも、本文と同じ「見る」切り替えを使う。 */
export function StyleChoiceSwitcher({ viewing, onView, chosen, disabled = false, allowedStyles, choosable, invalid = false }: Pick<StyleChoiceStepProps, 'viewing' | 'onView' | 'chosen' | 'disabled' | 'choosable'> & { allowedStyles?: readonly AccountStyle[]; /** 選ばずに保存を押した時だけ（共通部品の赤枠）。 */ invalid?: boolean }) {
  const script = STYLE_EXPERIENCE_SCRIPT
  const isUnavailable = (style: AccountStyle) => allowedStyles ? !allowedStyles.includes(style) : false
  const note = (style: AccountStyle) => chosen === style ? '（選んでいます）' : choosable && !choosable.includes(style) ? `（${PREPARING_WORD}）` : ''
  return <div id={STYLE_SWITCHER_ID} className={styles.switcher} data-style-switcher>
    <div className={styles.switcherSegments}>
      <SegmentedControl
        aria-label="見るスタイル"
        value={viewing}
        onChange={onView}
        disabled={disabled}
        invalid={invalid}
        options={STYLE_CHOICE_ORDER.map((style) => {
          const name = script.styles[style].label
          const option = { value: style, disabled: isUnavailable(style) }
          return chosen === style
            ? { ...option, label: <span className={styles.option}>{name}<Check aria-hidden="true" className={styles.optionCheck} /></span>, ariaLabel: `${name}${note(style)}` }
            : { ...option, label: name, ...(note(style) ? { ariaLabel: `${name}${note(style)}` } : {}) }
        })}
      />
    </div>
    <div className={styles.switcherSelect}>
      <Select aria-label="見るスタイル" value={viewing} onChange={value => onView(value as AccountStyle)} size="full" disabled={disabled} invalid={invalid}
        options={STYLE_CHOICE_ORDER.map(style => ({ value: style, label: `${script.styles[style].label}${note(style)}`, disabled: isUnavailable(style) }))} />
    </div>
  </div>
}

export default function StyleChoiceStep({ accountName, accountLabel, viewing, onView, chosen, onChoose, disabled = false, switcher = 'inline', detail: controlledDetail, onDetailChange, demoPage, onDemoPage, choosable, current = null, chooseInvalid = false }: StyleChoiceStepProps) {
  const script = STYLE_EXPERIENCE_SCRIPT
  const viewed = script.styles[viewing]
  const notReady = choosable ? !choosable.includes(viewing) : false
  const [localDetail, setLocalDetail] = useState(false)
  const [localPage, setLocalPage] = useState(0)
  const detail = controlledDetail ?? localDetail
  const page = demoPage ?? localPage
  const setDetail = (value: boolean) => { setLocalDetail(value); onDetailChange?.(value) }
  const setPage = (value: number) => { setLocalPage(value); onDemoPage?.(value) }
  useEffect(() => { setLocalPage(0); onDemoPage?.(0) }, [viewing])
  const openRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const previousViewing = useRef(viewing)
  useEffect(() => {
    if (previousViewing.current === viewing) return
    previousViewing.current = viewing
    const scrollBody = rootRef.current?.closest<HTMLElement>('[data-window-body]')
    if (scrollBody) scrollBody.scrollTop = 0
  }, [viewing])
  const previousDetail = useRef(detail)
  useEffect(() => {
    if (previousDetail.current === detail) return
    previousDetail.current = detail
    if (detail) { restoreFocus.current = true; rootRef.current?.querySelector<HTMLElement>('[data-demo-heading]')?.focus() }
    else if (restoreFocus.current) {
      if (disabled) document.getElementById(STYLE_CHOICE_START_ID)?.focus()
      else openRef.current?.focus()
      restoreFocus.current = false
    }
  }, [detail, disabled])

  return (
    <div ref={rootRef} className={styles.root}>
      {switcher === 'inline' ? <div className={styles.demoSwitcher}><StyleChoiceSwitcher viewing={viewing} onView={onView} chosen={chosen} disabled={disabled} choosable={choosable} /></div> : null}
      {detail ? <StyleDemoPages accountName={accountName} accountLabel={accountLabel} viewing={viewing} page={page} onPage={setPage} chosen={chosen} onChoose={onChoose} disabled={disabled} /> : <>
      <div className={styles.showcase} data-style-choice-showcase>
        <section className={styles.can} aria-labelledby={STYLE_CHOICE_START_ID}>
          <div className={styles.canHead}>
            <h3 id={STYLE_CHOICE_START_ID} tabIndex={-1} className={styles.canTitle}>{`${viewed.label}でできること`}</h3>
            {current === viewing ? <StatusBadge tone="info" dot>今のスタイル</StatusBadge> : null}
            {notReady ? <StatusBadge tone="neutral" dot>{PREPARING_WORD}</StatusBadge> : null}
          </div>
          <ul className={styles.canList}>
            {viewed.can.map((item) => <li key={item.text} className={styles.canItem}><Check aria-hidden="true" className={styles.canIcon} />{item.text}</li>)}
          </ul>
        </section>
        <Card surface="muted" layout="block" contentPadding="var(--polish-space-card)" className={styles.frame} aria-label="見本">
          <StyleChoiceVideo key={viewing} style={viewing} accountName={accountName} accountLabel={accountLabel} />
        </Card>
        <div className={styles.actions}>
          <DialogActions align="center" layout="inline" padding="none" note={styleNotReadyNote(notReady)}><StyleChooseAction viewing={viewing} chosen={chosen} onChoose={onChoose} disabled={disabled} unavailableReason={notReady ? STYLE_NOT_READY_REASON : null} reasonId={STYLE_NOT_READY_REASON_ID} invalid={chooseInvalid} />
          <Button ref={openRef} onClick={() => { setPage(0); setDetail(true) }} disabled={disabled}>詳しく見る</Button></DialogActions>
        </div>
      </div>
      </>}
    </div>
  )
}

/** 下の帯の 1 行。見ているスタイルではなく、選んでいるスタイルを言う。 */
export function StyleChoiceStatus({ chosen, emptyText = 'まだ選んでいません' }: { chosen: AccountStyle | null; emptyText?: string }) {
  return (
    <span className={styles.status} role="status">
      {chosen ? `選んでいるスタイル：${STYLE_EXPERIENCE_SCRIPT.styles[chosen].label}` : emptyText}
    </span>
  )
}
