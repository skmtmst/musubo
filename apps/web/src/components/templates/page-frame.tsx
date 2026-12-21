import type { ComponentProps, CSSProperties, ReactNode, Ref } from 'react'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { PageHelp } from '@/components/shared/page-explanation'
import ScreenExplanation from '@/components/shared/screen-explanation'
import styles from './page-templates.module.css'
import PageHeadingActions from './page-heading-actions'
export { PageFooter } from './page-footer'

export interface PageHeadingProps {
  readOnlyBand?: boolean | 'hq'
  /** 上の権限帯と押せない操作で同じ理由を使う。 */
  readOnlyNeed?: ComponentProps<typeof ReadOnlyNotice>['need']
  /** 一覧の頭だけ：閲覧の帯を見出しと操作の行の下の全幅の行へ置く。渡さない型は題の列の中のまま。 */
  noticeRow?: 'full'
  title: ReactNode
  subtitle?:ReactNode
  /** 認証画面では h1。管理画面内では外側の h1 に続く h2。 */
  titleAs?: 'h1' | 'h2'
  titleId?: string
  titleTabIndex?: number
  /** 既存の枠が外側の余白を持つときだけ指定。 */
  inset?: 'none'
  /** 題は32/600/40。compact は題の周りの余白・間隔だけを詰める。 */
  headingSize?: 'regular' | 'compact' | 'large'
  /** 頭の上の余白を絵の値にする。渡さないときは共通の 16（`--tpl-head-pad-top`）のまま。 */
  padTop?: number
  /** 題と説明の間を絵の値にする。渡さないときは共通の 8（`--tpl-head-gap`）のまま。 */
  textGap?: number
  /*
   * 題を小さくする。`'sub'` は 18/700/27。
   * 決まりの板（`docs/v8-design-rules.md` 「文字の段」）はページの題を 22/700 と書くが、
   * ★V8 の絵では板の中の小さな板（例 デリバリー受注の「注文履歴・売上」「品切れ・在庫」）を
   * 18/700/27 で描いている。正本の順位は 使いやすさ → 絵 → 決まりの板 → 共通部品 なので
   * 絵に合わせる。渡さない画面はこれまでどおり 22/700/32 のまま。
   */
  titleSize?: 'sub' | 'workspace'
  /** 説明の文字を本文の大きさ（13/20）にする。渡さないときは補足の 12/19 のまま。 */
  subtitleSize?: 'body'
  /** 一覧・詳細の頭と本文の間を詰める口。指定しない画面には効かない。 */
  bottomSpacing?: 'compact'
  /** 下のタブが区切り線を持つときだけ、見出しの線を外す。 */
  separator?: 'none'
  /** ：画面全体の説明。題の横から開閉し、人ごと・画面ごとに覚える。 */
  help?: ReactNode
  /** 説明を開いた時、後続の本文を覆わない余白を取る。 */
  helpReserveSpace?: boolean
  /** 詳細の顔など、題の前に置く識別の印。 */
  leading?: ReactNode
  /** いつも出る画面全体の説明。短い用語の説明 help とは別に渡す。 */
  explanation?: ReactNode
  explanationKey?: string
  /** 題の隣の状態の札・名前を変える操作。 */
  titleAccessory?: ReactNode
  /** The screen explanation follows help without moving the title's other accessories. */
  explanationToggle?: ReactNode
  /**
   * @deprecated ★V8 では描かない（オーナー 2026-10-08「全部消す」）。
   * 板の頭の「← 〇〇へ」は、上の帯のパンくず（usePageCrumbs）と下の帯の［キャンセル］に任せる。
   * 渡しても型が捨てる（画面ごとに消して回らないための受け口。呼び出し側は追って外す）。
   */
  identity?: ReactNode
  actionsPresentation?: 'buttons'
  actions?: ReactNode
  /** 見出しと同じ段の右に置く、1行の状態。 */
  statusNote?: ReactNode
  /** 題と説明の下の行に置く、来た道の案内（★BG-B `qIp42` の `HLq5w`・`Y5UR7`）。 */
  crumbs?: ReactNode
  /**
   * 手順。型の共通部品 `<Steps>`（Fa8ED）を渡す。置き場所は1つだけ：題と説明のすぐ下・左寄せ・1行
   * （決まりの板 q1xNMz・2026-10-08 オーナー）。題の行の右には操作（actions）だけを置く。
   */
  steps?: ReactNode
  /** 説明が無い板で、題のすぐ下へ手順を詰める。 */
  stepsSpacing?: 'compact'
  /** 題と説明に続くタブ。渡した画面だけ頭の中へ置く。 */
  tabs?: ReactNode
}

/** 型の外に残るページの題も同じ文字の決まりを使う。窓・カードには使わない。画面の題なので h1（パンくずは見出しにしない）。 */
export function PageTitle({ children, as: Tag = 'h1', className }: {
  children: string; as?: 'h1' | 'h2'; className?: string
}) {
  return <Tag className={[styles.pageTitle, className].filter(Boolean).join(' ')} title={children} data-page-title>{children}</Tag>
}

/** 板の頭の寸法は型が持つ。操作・意味の説明は画面から渡す。 */
export function PageHeading({ title, subtitle, titleAs: HeadingTag = 'h1', titleId, titleTabIndex, help, helpReserveSpace, explanation, explanationKey, leading, titleAccessory, explanationToggle, actions, statusNote, actionsPresentation, crumbs, steps, tabs, readOnlyBand, readOnlyNeed, noticeRow, headingSize, padTop, textGap, titleSize, subtitleSize, bottomSpacing, separator, inset, stepsSpacing }: PageHeadingProps) {
  /* 戻る（identity）は描かない。戻るのは上の帯のパンくずと下の帯の［キャンセル］だけ（オーナー 2026-10-08）。 */
  /*
   * 絵の値を渡された分だけ、この頭の中だけに効く変数で下へ流す。`.heading`・`.title` は
   * すでにこの変数を読んでいるので、新しい選び方（セレクタ）は増えない。渡さない画面は
   * 共通の値のままで、他の板の見え方は変わらない。
   */
  const headStyle = padTop === undefined && textGap === undefined && titleSize === undefined
    ? undefined
    : ({
        ...(padTop === undefined ? null : { '--tpl-head-pad-top': `${padTop}px` }),
        ...(textGap === undefined ? null : { '--tpl-head-gap': `${textGap}px` }),
        ...(titleSize === 'sub' ? { '--tpl-title-size': '18px', '--tpl-title-lh': '27px' } : titleSize === 'workspace' ? { '--tpl-title-size': '24px', '--tpl-title-lh': '37px', '--tpl-title-weight': '600' } : null),
      } as CSSProperties)
  const notice = readOnlyBand ? <div className={styles.headingNotice} data-template-region="notice"><ReadOnlyNotice scope={readOnlyBand === 'hq' ? 'hq' : 'store'} need={readOnlyNeed} /></div> : null
  return <header className={styles.heading} style={headStyle} data-template-region="heading" data-heading-inset={inset} data-heading-size={headingSize} data-subtitle-size={subtitleSize} data-bottom-spacing={bottomSpacing} data-heading-separator={separator} data-has-steps={!!steps || undefined} data-steps-spacing={stepsSpacing} data-has-crumbs={!!crumbs || undefined}>
    {leading}
    <div className={styles.headingText}>
      <ScreenExplanation titleClassName={styles.titleRow} screenKey={explanationKey} title={<><HeadingTag id={titleId} tabIndex={titleTabIndex} className={styles.title} title={typeof title === 'string' ? title : undefined}>{title}</HeadingTag>{titleAccessory}<PageHelp label={typeof title === 'string' ? `${title}の説明` : '画面の説明'} help={help} reserveSpace={helpReserveSpace} toggle={explanationToggle} explanation={explanation} /></>} />
      {subtitle?<p className={styles.subtitle}>{subtitle}</p>:null}
      {noticeRow === 'full' ? null : notice}
      {tabs ? <div className={styles.headingTabs} data-template-region="heading-tabs">{tabs}</div> : null}
    </div>
    {noticeRow === 'full' ? notice : null}
    {crumbs ? <div className={styles.crumbs} data-template-region="crumbs">{crumbs}</div> : null}
    {steps ? <div className={styles.steps} data-template-region="steps">{steps}</div> : null}
    {statusNote ? <span className={styles.headingStatus}>{statusNote}</span> : null}
    {actions ? <div className={styles.actions}><PageHeadingActions presentation={actionsPresentation}>{actions}</PageHeadingActions></div> : null}
  </header>
}

export function PageFrame({ kind, children, boardId, layout, heightMode, standalone = false, hasFooter = false, skeleton = false, elementRef, createPlacement }: {
  kind: string; children: ReactNode; boardId?: string; layout?: string; heightMode?: 'viewport' | 'content'; standalone?: boolean; hasFooter?: boolean; skeleton?: boolean; elementRef?: Ref<HTMLDivElement>; createPlacement?: 'heading' | 'narrow-heading'
}) {
  const resolvedHeight = heightMode ?? (kind === 'list' && !standalone ? 'content' : undefined)
  return <div ref={elementRef} className={styles.frame} data-frame-height={resolvedHeight} data-height-mode={resolvedHeight} data-list-skeleton={skeleton || kind === 'list' ? 'templates' : undefined} data-page-template={kind} data-list-create-placement={createPlacement} data-template-layout={layout} data-design-node={boardId} data-standalone={standalone || undefined} data-has-footer={hasFooter || undefined}>{children}</div>
}

/** 内容で終わる板の本文。下の24はPageFrameが持ち、本文と二重にしない。 */
export function PageContent({ children, layout, ...props }: Omit<import('react').HTMLAttributes<HTMLDivElement>, 'className' | 'style'> & { layout?: 'columns' | 'stats' }) {
  return <div {...props} className={styles.pageContent} data-content-layout={layout} data-template-region="content">{children}</div>
}
