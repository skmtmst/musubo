'use client'

import { useId, useRef, useState, type ReactNode } from 'react'
import { Braces } from 'lucide-react'
import type { InterpolationCandidate, InterpolationCategory } from '@line-crm/shared'
import Dialog from './dialog'
import Button from './button'
import Notice from './notice'
import SearchField from './search-field'
import DateField from './date-field'
import HelpTip from './help-tip'
import StatusBadge from './status-badge'
import { Skeleton } from './skeleton'
import { Field } from './form-controls'
import { TextField } from './text-field'
import { InboxToolButton } from './inbox-composer'
import MessageInsertRow from './message-insert-row'
import { INTERPOLATION_CATEGORY_LABELS, interpolationBlockedReason, validInterpolationDate, validInterpolationOffset } from './interpolation-candidates'
import type { InterpolationCatalog } from './use-interpolation-candidates'
import styles from './interpolation-picker.module.css'

export interface InterpolationPickerProps {
  catalog: InterpolationCatalog
  /** 店・利用先・配布先・権限の変更で開いていた選択も取り消す。 */
  scopeKey: string
  onInsert: (token: string) => void
  count?: ReactNode
  disabled?: boolean
  title?: string
  lockedReason?: string
  canChangeNow?: () => boolean
  /** 入口の置き方（既定 'footer'＝枠の下の低い行、'inline'＝1行の欄の右の中、'inbox-tool'＝受信箱の上の段、'toolbar'＝上のボタン列）。 */
  triggerVariant?: 'footer' | 'inline' | 'inbox-tool' | 'toolbar'
}

type DateCalcKind = 'offset' | 'until'

type PickerEntry =
  | {
      kind: 'candidate'
      id: string
      category: InterpolationCategory
      label: string
      example: string | null
      isAttachment: boolean
      searchText: string
      reason: string | null
      candidate: InterpolationCandidate
    }
  | {
      kind: 'date-calc'
      calc: DateCalcKind
      id: string
      category: 'date'
      label: string
      example: string
      isAttachment: false
      searchText: string
      reason: string | null
    }

const CATEGORY_ORDER = Object.keys(INTERPOLATION_CATEGORY_LABELS) as InterpolationCategory[]

function summarizeUnavailable(entries: readonly PickerEntry[], searching: boolean): string {
  if (searching) return `検索に当たった使えない項目 ${entries.length}件`
  const categories = [...new Set(entries.map(entry => entry.category))]
  if (categories.length === 1) {
    const categoryLabel = INTERPOLATION_CATEGORY_LABELS[categories[0]!]
    if (entries.every(entry => entry.isAttachment)) return `${categoryLabel} ${entries.length}件は、本文には直接差し込めません`
    if (entries.every(entry => entry.kind === 'candidate' && entry.candidate.disabledReason?.code === 'resolver_pending')) {
      return `${categoryLabel} ${entries.length}件は、この配信・送信ではまだ使えません`
    }
    return `${categoryLabel} ${entries.length}件は、この配信・送信では使えません`
  }
  return `この配信・送信では使えない項目が ${entries.length}件あります`
}

function groupByReason(entries: readonly PickerEntry[]): Array<{ reason: string; items: PickerEntry[] }> {
  const map = new Map<string, PickerEntry[]>()
  for (const entry of entries) {
    const reason = entry.reason ?? 'この項目は、この利用先では差し込めません。'
    const bucket = map.get(reason)
    if (bucket) bucket.push(entry)
    else map.set(reason, [entry])
  }
  return [...map.entries()].map(([reason, items]) => ({ reason, items }))
}

/** 共通の選ぶ口。候補はAPI契約に従い、本文の値やカーソルは呼出し元が持つ。 */
export default function InterpolationPicker({ catalog, scopeKey, onInsert, count, disabled, title, lockedReason, canChangeNow, triggerVariant = 'footer' }: InterpolationPickerProps) {
  const searchInputId = useId()
  scopeKey = `${scopeKey}:${catalog.scopeKey}`
  const changeAllowed = canChangeNow?.() !== false
  const gate = useRef({ scopeKey, disabled, lockedReason, changeAllowed })
  if (
    gate.current.scopeKey !== scopeKey ||
    gate.current.disabled !== disabled ||
    gate.current.lockedReason !== lockedReason ||
    gate.current.changeAllowed !== changeAllowed
  ) {
    gate.current = { scopeKey, disabled, lockedReason, changeAllowed }
  }
  const [session, setSession] = useState<{
    scope: typeof gate.current
    query: string
    category: '' | InterpolationCategory
    offset: string
    targetDate: string
    expandedDate: DateCalcKind | null
    showUnavailable: boolean
  } | null>(null)

  const offset = session?.offset ?? '1'
  const targetDate = session?.targetDate ?? ''
  const validTarget = validInterpolationDate(targetDate)
  const latest = useRef({ catalog, scopeKey, disabled, lockedReason, canChangeNow })
  latest.current = { catalog, scopeKey, disabled, lockedReason, canChangeNow }
  const allowed = () => !latest.current.disabled && !latest.current.lockedReason && latest.current.canChangeNow?.() !== false
  const open = session?.scope === gate.current && allowed()
  const query = session?.query ?? ''
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const searching = normalizedQuery.length > 0
  const category = session?.category ?? ''

  const allEntries: PickerEntry[] = catalog.state === 'ready'
    ? [
        ...catalog.candidates.map((item): PickerEntry => ({
          kind: 'candidate',
          id: item.id,
          category: item.category,
          label: item.label,
          example: item.example,
          isAttachment: item.type === 'attachment',
          searchText: `${item.label} ${INTERPOLATION_CATEGORY_LABELS[item.category]} ${item.source.formId ?? ''}`.toLocaleLowerCase(),
          reason: interpolationBlockedReason(item),
          candidate: item,
        })),
        {
          kind: 'date-calc',
          calc: 'offset',
          id: '__date_offset__',
          category: 'date',
          label: '何日後の日付',
          example: `配信日の${validInterpolationOffset(offset) ? Number(offset) : 1}日後`,
          isAttachment: false,
          searchText: `何日後の日付 配信日の何日後 ${INTERPOLATION_CATEGORY_LABELS.date}`.toLocaleLowerCase(),
          reason: catalog.capabilities.dateOffset ? null : 'この利用先では、配信日の何日後という日付は使えません。',
        },
        {
          kind: 'date-calc',
          calc: 'until',
          id: '__days_until__',
          category: 'date',
          label: '目標日までの日数',
          example: '目標日までの残り日数',
          isAttachment: false,
          searchText: `目標日までの日数 日数を数える目標日 ${INTERPOLATION_CATEGORY_LABELS.date}`.toLocaleLowerCase(),
          reason: catalog.capabilities.daysUntil ? null : 'この利用先では、目標日までの日数は使えません。',
        },
      ]
    : []

  const nonEmptyCategories = CATEGORY_ORDER.filter(cat => allEntries.some(entry => entry.category === cat))
  const activeCategory: '' | InterpolationCategory = category && nonEmptyCategories.includes(category) ? category : ''

  const queryMatched = allEntries.filter(entry => !searching || entry.searchText.includes(normalizedQuery))
  const scopedEntries = queryMatched.filter(entry => !activeCategory || entry.category === activeCategory)
  const usableEntries = scopedEntries.filter(entry => entry.reason === null)
  const unavailableEntries = scopedEntries.filter(entry => entry.reason !== null)

  const totalUsableMatched = queryMatched.filter(entry => entry.reason === null).length
  const allScopedUnavailable = usableEntries.length === 0 && unavailableEntries.length > 0
  const unavailableExpanded = Boolean(session?.showUnavailable) || searching || allScopedUnavailable

  const usableGroups = (activeCategory ? [activeCategory] : nonEmptyCategories)
    .map(cat => ({ category: cat, label: INTERPOLATION_CATEGORY_LABELS[cat], items: usableEntries.filter(entry => entry.category === cat) }))
    .filter(group => group.items.length > 0)

  const reasonGroups = groupByReason(unavailableEntries)

  const insertCandidate = (item: InterpolationCandidate) => {
    const current = latest.current
    if (!allowed() || gate.current !== session?.scope || current.catalog.state !== 'ready') return
    const fresh = current.catalog.candidates.find(candidate => candidate.id === item.id && candidate.token === item.token)
    if (!fresh || interpolationBlockedReason(fresh)) return
    onInsert(fresh.token)
    setSession(null)
  }

  const openPicker = () => {
    if (allowed()) {
      setSession({
        scope: gate.current,
        query: '',
        category: '',
        offset: '1',
        targetDate: '',
        expandedDate: null,
        showUnavailable: false,
      })
    }
  }

  const triggerDisabled = Boolean(disabled || !changeAllowed)
  const trigger =
    triggerVariant === 'inbox-tool' ? (
      <InboxToolButton
        type="button"
        disabled={triggerDisabled}
        title={title}
        lockedReason={lockedReason}
        data-active={open ? '' : undefined}
        aria-haspopup="dialog"
        aria-expanded={Boolean(open)}
        onClick={openPicker}
      >
        <Braces aria-hidden="true" size={16} />
        差し込む
      </InboxToolButton>
    ) : triggerVariant === 'toolbar' ? (
      <Button
        type="button"
        variant="secondary"
        disabled={triggerDisabled}
        title={title}
        lockedReason={lockedReason}
        aria-haspopup="dialog"
        aria-expanded={Boolean(open)}
        onClick={openPicker}
      >
        <Braces aria-hidden="true" size={16} />
        差し込む
      </Button>
    ) : (
      <MessageInsertRow count={count} hideLabel inline={triggerVariant === 'inline'}>
        <Button
          type="button"
          variant="text"
          size="insert"
          disabled={triggerDisabled}
          title={title}
          lockedReason={lockedReason}
          aria-haspopup="dialog"
          aria-expanded={Boolean(open)}
          onClick={openPicker}
        >
          <Braces aria-hidden="true" size={14} />
          差し込む
        </Button>
      </MessageInsertRow>
    )

  return <>
    {trigger}
    <Dialog
      dirty={false}
      open={Boolean(open)}
      title="差し込む項目を選ぶ"
      headerIcon={false}
      showCloseButton={false}
      widthPreset="picker"
      initialFocusId={searchInputId}
      contentLayout="form"
      designHeaderPadding="var(--space-20) var(--space-24) var(--space-12)"
      designContentPadding="0"
      fitViewport
      titleHelp={
        <HelpTip label="差し込む項目の説明" block>
          <div className={styles.helpBody}>
            <p className={styles.helpLine}>選んだ項目は、送信時に受け取る人ごと・お店ごとの値へ置き換わります。右の例は見本で、実際のお客さまの情報ではありません。</p>
            <p className={styles.helpLine}>文字の差し込みと画像・PDFなどの添付は別の操作です。「添付」の印が付いた項目は、本文ではなく添付の欄から選んでください。</p>
          </div>
        </HelpTip>
      }
      onCancel={() => setSession(null)}
      footer={
        <div className={styles.footerBar}>
          <Button variant="secondary" onClick={() => setSession(null)}>閉じる</Button>
        </div>
      }
    >
      <div className={styles.shell}>
        <div className={styles.searchBox}>
          <SearchField
            id={searchInputId}
            width="100%"
            aria-label="差し込む項目を検索"
            placeholder="項目名で検索"
            value={query}
            updateMode="immediate"
            onChange={nextQuery => setSession(current => current ? { ...current, query: nextQuery } : null)}
            onClear={() => setSession(current => current ? { ...current, query: '' } : null)}
          />
        </div>

        <div className={styles.main}>
          {catalog.state === 'loading' ? (
            <>
              <div className={styles.sidebar} aria-hidden="true">
                {Array.from({ length: 5 }, (_, index) => (
                  <div key={index} className={styles.skeletonCat}>
                    <Skeleton height={14} width="65%" />
                    <Skeleton height={12} width={20} />
                  </div>
                ))}
              </div>
              <div className={styles.pane} aria-busy="true" role="status" aria-label="候補を読み込んでいます">
                {Array.from({ length: 6 }, (_, index) => (
                  <div key={index} className={styles.skeletonRow}>
                    <Skeleton height={14} width="42%" />
                    <Skeleton height={12} width="28%" />
                  </div>
                ))}
              </div>
            </>
          ) : catalog.state === 'failed' ? (
            <div className={styles.statePane}>
              <Notice
                tone="danger"
                action={<Button variant="secondary" size="compact" onClick={catalog.reload}>読み直す</Button>}
              >
                候補を読み込めませんでした。通信を確かめて、もう一度読み込んでください。
              </Notice>
            </div>
          ) : catalog.state === 'idle' ? (
            <div className={styles.statePane}>
              <p className={styles.emptyNote} role="status">お店と利用先を選んでください。</p>
            </div>
          ) : !allEntries.some(entry => entry.reason === null) ? (
            <div className={styles.statePane}>
              <Notice tone="info">
                {catalog.candidates.find(item => item.disabledReason?.code === 'unsupported_surface')?.disabledReason?.message ?? 'この送信では差し込める項目がありません。お店の設定や項目の状態を確認するか、個別トークから送ってください。'}
              </Notice>
            </div>
          ) : (
            <>
              <nav className={styles.sidebar} aria-label="差し込みの種類">
                <button
                  type="button"
                  className={styles.catButton}
                  aria-current={activeCategory === '' ? 'true' : undefined}
                  onClick={() => setSession(current => current ? { ...current, category: '', showUnavailable: false } : null)}
                >
                  <span className={styles.catLabel} title="すべて">すべて</span>
                  <span className={styles.catCount}>
                    {queryMatched.length > 0 && totalUsableMatched === 0 ? '使えません' : totalUsableMatched.toLocaleString()}
                  </span>
                </button>
                {nonEmptyCategories.map(cat => {
                  const label = INTERPOLATION_CATEGORY_LABELS[cat]
                  const catMatched = queryMatched.filter(entry => entry.category === cat)
                  const catUsable = catMatched.filter(entry => entry.reason === null).length
                  const countText = catMatched.length > 0 && catUsable === 0 ? '使えません' : catUsable.toLocaleString()
                  return (
                    <button
                      type="button"
                      key={cat}
                      className={styles.catButton}
                      aria-current={activeCategory === cat ? 'true' : undefined}
                      onClick={() => setSession(current => current ? { ...current, category: cat, showUnavailable: false } : null)}
                    >
                      <span className={styles.catLabel} title={label}>{label}</span>
                      <span className={styles.catCount}>{countText}</span>
                    </button>
                  )
                })}
              </nav>

              <div className={styles.paneColumn}>
              <div className={styles.pane} data-interpolation-scroll-pane="">
                {usableGroups.map(group => (
                  <section key={group.category} className={styles.group} aria-label={group.label}>
                    <h3 className={styles.groupHeading}>{group.label}</h3>
                    <ul className={styles.list}>
                      {group.items.map(entry => {
                        if (entry.kind === 'candidate') {
                          return (
                            <li key={entry.id} className={styles.listItem}>
                              <button
                                type="button"
                                className={styles.row}
                                data-has-example={entry.example ? '' : undefined}
                                aria-label={`${entry.label}を差し込む`}
                                onClick={() => insertCandidate(entry.candidate)}
                              >
                                {entry.isAttachment && entry.example ? (
                                  <span className={styles.itemLead}>
                                    <span className={styles.itemName} title={entry.label}>{entry.label}</span>
                                    <StatusBadge tone="neutral" dot={false} size="compact">添付</StatusBadge>
                                  </span>
                                ) : (
                                  <>
                                    <span className={styles.itemName} title={entry.label}>{entry.label}</span>
                                    {entry.isAttachment ? <StatusBadge tone="neutral" dot={false} size="compact">添付</StatusBadge> : null}
                                  </>
                                )}
                                {entry.example ? <span className={styles.itemExample} title={entry.example}>{entry.example}</span> : null}
                                <span className={styles.itemAction} aria-hidden="true">
                                  <span className={styles.actionIdle}>＋</span>
                                  <span className={styles.actionHover}>差し込む</span>
                                </span>
                              </button>
                            </li>
                          )
                        }
                        const isExpanded = session?.expandedDate === entry.calc
                        return (
                          <li key={entry.id} className={styles.listItem}>
                            <button
                              type="button"
                              className={styles.row}
                              data-has-example=""
                              data-expanded={isExpanded || undefined}
                              aria-expanded={isExpanded}
                              aria-label={`${entry.label}を設定する`}
                              onClick={() =>
                                setSession(current =>
                                  current ? { ...current, expandedDate: current.expandedDate === entry.calc ? null : entry.calc } : null,
                                )
                              }
                            >
                              <span className={styles.itemName} title={entry.label}>{entry.label}</span>
                              <span className={styles.itemExample} title={entry.example}>{entry.example}</span>
                              <span className={styles.itemAction} aria-hidden="true">
                                <span className={styles.actionIdle}>{isExpanded ? 'たたむ' : '＋'}</span>
                                <span className={styles.actionHover}>{isExpanded ? 'たたむ' : '設定する'}</span>
                              </span>
                            </button>
                            {isExpanded && entry.calc === 'offset' ? (
                              <div className={styles.datePanel}>
                                <div className={styles.dateFieldWrap}>
                                  <Field label="配信日の何日後" optional={false}>
                                    <TextField
                                      aria-label="配信日の何日後"
                                      type="number"
                                      min={0}
                                      max={999}
                                      step={1}
                                      value={offset}
                                      onChange={event => setSession(current => current ? { ...current, offset: event.target.value } : null)}
                                    />
                                  </Field>
                                </div>
                                <Button
                                  variant="primary"
                                  disabled={!validInterpolationOffset(offset)}
                                  disabledReason="0から999までの整数を入れてください。"
                                  onClick={() => {
                                    if (
                                      !allowed() ||
                                      gate.current !== session?.scope ||
                                      latest.current.catalog.state !== 'ready' ||
                                      !latest.current.catalog.capabilities.dateOffset ||
                                      !validInterpolationOffset(offset)
                                    ) {
                                      return
                                    }
                                    onInsert(`{{date+${Number(offset)}}}`)
                                    setSession(null)
                                  }}
                                >
                                  日付を差し込む
                                </Button>
                              </div>
                            ) : null}
                            {isExpanded && entry.calc === 'until' ? (
                              <div className={styles.datePanel}>
                                <div className={styles.dateFieldWrap}>
                                  <Field label="日数を数える目標日" optional={false}>
                                    <DateField
                                      aria-label="日数を数える目標日"
                                      value={targetDate}
                                      onChange={nextDate => setSession(current => current ? { ...current, targetDate: nextDate } : null)}
                                    />
                                  </Field>
                                </div>
                                <Button
                                  variant="primary"
                                  disabled={!validTarget}
                                  disabledReason="目標日を選んでください。"
                                  onClick={() => {
                                    if (
                                      !allowed() ||
                                      gate.current !== session?.scope ||
                                      latest.current.catalog.state !== 'ready' ||
                                      !latest.current.catalog.capabilities.daysUntil ||
                                      !validTarget
                                    ) {
                                      return
                                    }
                                    onInsert(`{{days_until:${targetDate}}}`)
                                    setSession(null)
                                  }}
                                >
                                  日数を差し込む
                                </Button>
                              </div>
                            ) : null}
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                ))}

                {usableEntries.length === 0 && unavailableEntries.length === 0 ? (
                  <p className={styles.emptyNote} role="status">
                    {searching || activeCategory ? '条件に合う項目がありません。検索や種類を変えてください。' : '差し込める項目がありません。'}
                  </p>
                ) : null}

                {unavailableEntries.length > 0 ? (
                  <div className={styles.unavailableBox}>
                    {searching || allScopedUnavailable ? (
                      <div className={styles.unavailableToggle} role="heading" aria-level={3}>
                        <span className={styles.unavailableSummary}>{summarizeUnavailable(unavailableEntries, searching)}</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={styles.unavailableToggle}
                        aria-expanded={unavailableExpanded}
                        onClick={() => setSession(current => current ? { ...current, showUnavailable: !current.showUnavailable } : null)}
                      >
                        <span className={styles.unavailableSummary} title={summarizeUnavailable(unavailableEntries, false)}>
                          {summarizeUnavailable(unavailableEntries, false)}
                        </span>
                        <span className={styles.unavailableToggleAction}>
                          {unavailableExpanded ? 'たたむ' : <>見る<span aria-hidden="true"> ›</span></>}
                        </span>
                      </button>
                    )}

                    {unavailableExpanded ? (
                      <div className={styles.unavailableGroups}>
                        {reasonGroups.map(group => (
                          <div key={group.reason} className={styles.reasonGroup}>
                            <p className={styles.reasonHeading}>{group.reason}</p>
                            <ul className={styles.blockedList}>
                              {group.items.map(entry => (
                                <li key={entry.id}>
                                  <button
                                    type="button"
                                    className={styles.blockedRow}
                                    aria-disabled="true"
                                    aria-label={`${entry.label}を差し込む`}
                                    onClick={() => {}}
                                  >
                                    <span className={styles.blockedName} title={entry.label}>{entry.label}</span>
                                    <span className={styles.blockedMeta}>
                                      {!activeCategory ? <span>{INTERPOLATION_CATEGORY_LABELS[entry.category]}</span> : null}
                                      {entry.isAttachment ? (
                                        <StatusBadge tone="neutral" dot={false} size="compact">添付</StatusBadge>
                                      ) : null}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
                {catalog.beforeStore ? (
                  <section className={styles.beforeStore} aria-label="お店を選ぶと出ます">
                    <div className={styles.beforeStoreText}>
                      <h3 className={styles.beforeStoreHeading}>お店を選ぶと出ます</h3>
                      <p className={styles.beforeStoreNote}>お店で作った友だち情報と、共通情報</p>
                    </div>
                    {catalog.beforeStore.onChooseStore ? <Button variant="secondary" size="compact" onClick={() => {
                      const choose = catalog.beforeStore?.onChooseStore
                      setSession(null)
                      /* この窓が閉じて元の場所へ焦点を戻した後に、選ぶ窓を開く。 */
                      requestAnimationFrame(() => choose?.())
                    }}>お店を選ぶ</Button> : null}
                  </section>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </Dialog>
  </>
}
