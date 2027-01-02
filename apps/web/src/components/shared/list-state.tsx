'use client'


import { useContext, useEffect, useMemo, useState, type HTMLAttributes, type ReactNode } from 'react'
import { Inbox, Lock } from 'lucide-react'
import Button from './button'
import TargetMissing from './target-missing'
import { loadFailureCopy, permissionDeniedMessage, type PermissionScope } from './api-error-message'
import { specificForbiddenDetail } from './role-forbidden-message'
import styles from './list-state.module.css'
import { DelayedSkeleton, ListSkeleton, type LoadingShape } from './skeleton'
import { ListNavigationAccount } from './list-navigation'
import { useWaitElapsed } from './wait-continuity'

/**
 * 一覧に中身を出せないときの1枚。
 *
 * **「1件も無い」と「読み込めなかった」を言い分けるための部品。**
 * 一覧はどれも `items.length === 0` だけを見て「ありません」と出していた。
 * 読み込みに失敗したときも同じ文が出るので、運用する人からは
 * 「登録したものが消えた」ように見える（PR #216 で3画面を直したが、
 * 直し方が画面ごとにばらばらだった）。ここに寄せる。
 *
 * 設計: `BDOJu` データがありません ／ `sZE9Q` 読み込んでいます ／
 *       `OLMp0` 表示できませんでした（★管理画面 4-2-C `yKEdO` で3つ並べてある）
 *
 * **`forbidden` に対応する設計の部品は無い。** 設計は「権限不足とエラーは
 * 今までどおり」としか決めていない。
 * 見た目は `BDOJu` と同じ枠のまま、絵と文言だけ変えている。
 * 専用の部品が描かれたら、ここを合わせ直す。
 */
export type ListStateKind = 'loading' | 'empty' | 'error' | 'forbidden'

export const LOADING_MESSAGE = '読み込んでいます'

/** 詳細の節だけが空のときは、一覧全体の絵や操作を増やさず1行で知らせる。 */
export function ListEmptyMessage({ children, as: Tag = 'p', appearance = 'default', ...props }: HTMLAttributes<HTMLElement> & { as?: 'p' | 'span'; appearance?: 'default' | 'caption'; children: ReactNode }) {
  return <Tag {...props} className={appearance === 'caption' ? styles.captionEmpty : styles.inlineEmpty}>{children}</Tag>
}
/**
 * 空の内訳。`createable` はまだ1件も無い（作る口を出す）、`readonly` は
 * 画面から作れない記録、`filtered` は絞り込みの結果が0件（R38）。
 * 0件の絞り込みに作る口を出すと、保存済みが消えたと誤読される。
 */
export type EmptyListPreset = 'createable' | 'readonly' | 'filtered'

/**
 * 設計 `hqTfD` / `u2ArlH`。24px の線画。
 *
 * `error` はここに無い。★管理画面 `x63W5x` の決まりで、失敗の1枚は
 * TargetMissing の error と同じ中立の見た目（canvas-sunken の丸＋
 * cloud-off、見出し ink 15px 太字、副ボタン「もう一度読み込む」1つ）に
 * する。赤い三角・赤い見出しはやめた（利用者の失敗ではないため）。
 */
const ICONS: Record<Exclude<ListStateKind, 'error' | 'loading'>, typeof Inbox> = {
  empty: Inbox,
  forbidden: Lock,
}

/**
 * 状態ごとの言葉。**画面側からも読めるように出す。**
 *
 * 一覧の外（帯や表の中）で同じ事故を伝える画面がある。そこで文言を
 * 書き直すと、**同じ事故が画面によって違う言葉になる**（リマインダは
 * 「リマインダの読み込みに失敗しました。もう一度お試しください。」で、
 * ほかは「表示できませんでした」だった）。ここから引く。
 */
/** 読めなかった表・数の言い方。読み込みの失敗を「0 件」に見せない。 */
export const UNKNOWN_COUNT_TEXT = '読み込めていないため件数は分かりません。'

export const PRESETS: Record<ListStateKind, { title: string; description: string }> = {
  loading: { title: LOADING_MESSAGE, description: 'このまま少しお待ちください。' },
  empty: { title: 'データがありません', description: '条件を変えるか、新しく作成してください。' },
  error: { title: '表示できませんでした', description: `${UNKNOWN_COUNT_TEXT}再読み込みしても直らない場合はエラー報告へ。` },
  forbidden: { title: '表示する権限がありません', description: permissionDeniedMessage() },
}

export const EMPTY_PRESETS: Record<EmptyListPreset, { title: string; description: string }> = {
  createable: PRESETS.empty,
  readonly: { title: '記録はありません', description: '記録が増えると、ここに表示されます。' },
  // R38: 絞り込みの結果が0件。「まだありません」と言わず、条件を外す口と
  // 一緒に使う（action に「条件を外す」ボタンを渡す）。
  filtered: { title: '条件に合うものがありません', description: '条件を変えるか、絞り込みを外してください。' },
}

function LoadingListState({ title, className, dataDesign, designNode, shape }: {
  title: string
  className?: string
  dataDesign?: string
  designNode?: string
  shape: LoadingShape
}) {
  const accountId = useContext(ListNavigationAccount)
  const waitedMs = useWaitElapsed()
  const scope = useMemo(() => ({ accountId }), [accountId])
  const [elapsedScope, setElapsedScope] = useState<typeof scope | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setElapsedScope(scope), 8_000)
    return () => clearTimeout(timer)
  }, [scope])

  return (
    <>
      <div data-list-state="loading" data-design={dataDesign} data-design-node={designNode} className={className} aria-busy="true" aria-label={title}>
        <DelayedSkeleton loading waitedMs={waitedMs} skeleton={<ListSkeleton shape={shape} />} />
      </div>
      {elapsedScope === scope ? <p role="status" className={styles.inlineEmpty}>時間がかかっています</p> : null}
    </>
  )
}

export default function ListState({
  kind,
  density,
  permissionScope = 'store',
  title,
  description,
  forbiddenDescription,
  permissionReason,
  action,
  actionLayout,
  onRetry,
  retrying = false,
  emptyPreset = 'createable',
  className,
  'data-design': dataDesign,
  'data-design-node': designNode,
  error,
  icon,
  loadingShape = 'list',
}: {
  /** 読み込み中の形。一覧＝list、ダッシュボード＝cards、予約の盤＝board。 */
  loadingShape?: LoadingShape
  permissionScope?: PermissionScope
  kind: ListStateKind
  /** 候補・フォルダなど、本文を保った一部分の状態。 */
  density?: 'compact'
  /** 空の表示で、その機能の印を渡す。 */
  icon?: ReactNode
  /** 設計どおりの文言で足りないとき（「まだタグがありません」など）だけ渡す。 */
  title?: string
  description?: string
  /** 403 のときだけ使う役割別の案内文。未指定なら共通の permissionScope 文を使う。 */
  forbiddenDescription?: string
  /** 権限以外にも分かっている制約。頼む先の文は部品が出す。 */
  permissionReason?: string
  /** 作成導線つきの空状態（設計 `fRgeK`）。押せる操作が画面の他所にあるなら渡さない。 */
  action?: ReactNode
  /** 失敗のカード内の複数操作を横に並べる。 */
  actionLayout?: 'row'
  /** もう一度読み込む。`error`・`forbidden` で押し口を出す。 */
  onRetry?: () => void
  /** 読み直している間。二度押しを止める。 */
  retrying?: boolean
  /** 画面から作れない記録一覧では、作成を促さない文言にする。 */
  emptyPreset?: EmptyListPreset
  className?: string
  /** 設計の節の印の受け口。共通化で印を落とさないため。 */
  'data-design'?: string
  'data-design-node'?: string
  /**
   * 捕まえた読み込み失敗（m23m）。`error` のときだけ見る。
   * 403 は権限の案内を残し、権限変更後にも読み直せるようにする。
   * 429 は待ち秒数（`Retry-After` があれば使う）を添える。
   * 画面は `title`・`description` で上書きできる。
   */
  error?: unknown
}) {
  if (kind === 'loading') return <LoadingListState title={title ?? PRESETS.loading.title} className={className} dataDesign={dataDesign} designNode={designNode} shape={loadingShape} />

  const preset = kind === 'empty' ? EMPTY_PRESETS[emptyPreset] : PRESETS[kind]

  // 失敗の1枚は TargetMissing の error と同じ中身を使う（★管理画面 `x63W5x`）。
  // 見た目が2か所でずれないように、ここで組み立て直さない。
  // className は付けない（見た目は TargetMissing が持つ。余白は親で付ける）。
  if (kind === 'error') {
    const failure = error === undefined ? null : loadFailureCopy(error, 'この画面', permissionScope)
    const specificForbidden = specificForbiddenDetail(error)
    return (
      <div className={density === 'compact' ? styles.compactError : undefined} data-list-state="error" role="alert" data-design={dataDesign} data-design-node={designNode}>
        <TargetMissing
          kind="error"
          density={density}
          title={title ?? failure?.title ?? preset.title}
          description={failure && !failure.retryable ? (specificForbidden || forbiddenDescription || failure.description) : description ?? failure?.description ?? preset.description}
          onRetry={onRetry ?? (() => window.location.reload())}
          retrying={retrying}
          action={onRetry ? undefined : action}
          actionLayout={actionLayout}
        />
        {onRetry ? action : null}
      </div>
    )
  }

  const Icon = ICONS[kind]

  // className は先に組む。JSX の中で足すと、直書きを数える仕掛け
  // （`scripts/design-debt.mjs`）から中身が見えなくなる。
  const rootClass = [styles.root, className].filter(Boolean).join(' ')
  const iconClass = styles.icon

  return (
    <div
      className={rootClass}
      data-list-state={kind}
      data-design={dataDesign}
      data-design-node={designNode}
      role={kind === 'forbidden' ? 'alert' : undefined}
    >
      <span className={styles.iconWrap} aria-hidden="true">{icon ?? <Icon aria-hidden="true" size={20} className={iconClass} />}</span>
      <p className={styles.title}>{title ?? preset.title}</p>
      <p className={styles.description}>{kind === 'forbidden' ? description ?? `${permissionReason ? `${permissionReason} ` : ''}${permissionDeniedMessage(permissionScope)}` : description ?? preset.description}</p>
      {kind === 'forbidden' ? <div className={styles.action}><Button busy={retrying} onClick={onRetry ?? (() => window.location.reload())}>{retrying ? '読み込んでいます' : 'もう一度読み込む'}</Button>{action}</div> : action ? <div className={styles.action}>{action}</div> : null}
    </div>
  )
}
