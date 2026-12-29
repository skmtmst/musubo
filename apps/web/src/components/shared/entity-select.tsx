'use client'

import dynamic from '@/components/shared/deferred-component'
import { useId } from 'react'
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { EntityPickerField, type EntityPickerFolder } from './entity-picker'
import ListState from './list-state'
import { ENTITY_KINDS, useMaybeAccount, type EntityKind } from './entity-picker-data'

const TemplatePreviewPhone = dynamic(() => import('./entity-picker-sources').then((module) => module.TemplatePreviewPhone), { ssr: false })
const FormPreviewPhone = dynamic(() => import('./entity-picker-sources').then((module) => module.FormPreviewPhone), { ssr: false })
import { isAllOption, splitOptionHeads } from './select-menu'
import type { SelectOption } from './select'
import selectStyles from './select.module.css'

export type EntitySelectOption = SelectOption & {
  color?: string | null
  hint?: string
  locked?: boolean
  folderId?: string | null
  folderIds?: string[]
  folderName?: string
  folderColor?: string | null
  folders?: EntityPickerFolder[]
  content?: string
}

/** 呼び出し元の一覧が持っているフォルダと本文を、選ぶ窓へ落とさず渡す。 */
export function entityOptionMetadata(row: object): Pick<EntitySelectOption, 'folderId' | 'folderIds' | 'folderName' | 'folderColor' | 'folders' | 'content'> {
  const data = row as Record<string, unknown>
  const folder = data.folderId ?? data.folder_id ?? data.groupId
  const hasFolder = 'folderId' in data || 'folder_id' in data || 'groupId' in data
  const folderIds = Array.isArray(data.folderIds) ? data.folderIds.filter((value): value is string => typeof value === 'string') : undefined
  const folders = Array.isArray(data.folders) ? data.folders as EntityPickerFolder[] : undefined
  return {
    ...(hasFolder ? { folderId: typeof folder === 'string' ? folder : null } : {}),
    ...(folderIds !== undefined ? { folderIds } : {}),
    folderName: typeof data.folderName === 'string' ? data.folderName : typeof data.groupName === 'string' ? data.groupName : undefined,
    folderColor: typeof data.folderColor === 'string' ? data.folderColor : typeof data.groupColor === 'string' ? data.groupColor : undefined,
    ...(folders ? { folders } : {}),
    content: typeof data.messageContent === 'string' && (data.messageType === 'text' || data.type === 'text') ? data.messageContent : undefined,
  }
}

type CommonProps = {
  windowIcon?: LucideIcon
  'aria-label': string
  'aria-describedby'?: string
  options: EntitySelectOption[]
  kind?: EntityKind
  accountId?: string | null
  noun?: string
  className?: string
  disabled?: boolean
  disabledReason?: string
  lockedReason?: string
  readOnly?: boolean
  /** 移行前のComboboxなど、任意の選択を空へ戻せる欄。 */
  clearable?: boolean
  error?: string
  invalid?: boolean
  id?: string
  name?: string
  label?: string
  /** 絞り込みの欄で、選んだ値の前に項目名を残す。窓の候補名は変えない。 */
  valuePrefix?: string
  /** 選択後は名前を優先し、補足は候補の窓だけに出す。 */
  hideSelectedMeta?: boolean
  placeholder?: string
  loading?: boolean
  candidatesStatus?: 'loading' | 'ready' | 'error' | 'forbidden'
  /** 候補を読めなかった時、窓の中に出す［もう一度読み込む］。 */
  onRetryCandidates?: () => void
  /**
   * 読み込みと関係なく選べる固定の項目の値（「なし」「担当者だけに知らせる」など）。渡すと、読み込み中・失敗の時も
   * 知らせを一覧の下に出してこの項目だけを選べるまま残す。読み終えていない候補（前のアカウントの残りなど）は並べない。
   */
  candidatesFixed?: readonly string[]
  /** 窓の一覧の下に足す知らせ（同じ欄で選べるほかの種類の候補を読めなかった時など）。一覧は隠さない。 */
  listNotice?: ReactNode
  createLabel?: (query: string) => string
  onCreate?: (query: string) => void
  defaultOpen?: boolean
  size?: 'standard' | 'page-size' | 'full' | 'content'
  width?: number
  /** 選択した名前が長い小さな設定欄だけ、札を小さい口で出す。 */
  compact?: boolean
  /** 狭い頭の欄（会話の頭の担当 ）：欄全体が押す口なので「変える ›」を出さず、名前の札だけにする。 */
  actionHidden?: boolean
  /** 呼び出し元の印は欄に入れず、窓を開く操作の意味を共通にする。 */
  icon?: ReactNode
  /** 欄の頭に出す印（会話の頭の担当の人の印など）。窓の頭の印にも使う。 */
  fieldIcon?: LucideIcon
  /** 移行前のSelectと同じ呼び出し口。 */
  treatment?: 'box' | 'text' | 'pill'
  menuHeading?: string
  confirmLabel?: string
}
export type EntitySelectProps = CommonProps & ({
  value: string
  onChange: (value: string) => void
  values?: never
} | {
  values: string[]
  onChange: (values: string[]) => void
  value?: never
})

/** 作ってある物専用の選択欄。値と保存処理はSelectと同じ、確定までは下書き。 */
export default function EntitySelect(props: EntitySelectProps) {
  const { 'aria-label': label, options, kind, disabled, readOnly, error, invalid, className, id, name, loading, size = props.values !== undefined ? 'full' : 'standard', width } = props
  const account = useMaybeAccount()
  const errorId = `${useId()}-error`
  const previewAccountName = props.accountId === undefined || props.accountId === account?.selectedAccountId ? account?.selectedAccount?.name : undefined
  const heads = splitOptionHeads(options, props.label)
  const candidatesUnsettled = props.candidatesStatus === 'loading' || props.candidatesStatus === 'error' || props.candidatesStatus === 'forbidden'
  /* 選んでいるのが固定の選択肢（すべて・未設定など）なら、候補の読み込みに関係なくその名前で言う。 */
  const fixedChosen = Boolean(props.candidatesFixed && props.value != null && props.candidatesFixed.includes(String(props.value)) && options.some((option) => option.value === String(props.value)))
  const shownOptions = props.candidatesFixed && candidatesUnsettled ? options.filter((option) => props.candidatesFixed!.includes(option.value)) : options
  const items = shownOptions.map((option) => ({ id: option.value, name: heads.labelOf(option), isDefault: option.value === '' || isAllOption(option), color: option.color, pill: option.value === '' || isAllOption(option) ? undefined : option.pill, disabled: option.disabled, locked: option.locked,
    folderId: option.folderId, ...(option.folderIds !== undefined ? { folderIds: option.folderIds } : {}), content: option.content, meta: option.description ?? option.hint }))
  const localFolders: EntityPickerFolder[] = [...new Map([
    ...shownOptions.flatMap((option) => option.folders ?? []),
    ...shownOptions.filter((option) => option.folderId && option.folderName)
      .map((option) => ({ id: option.folderId!, name: option.folderName!, color: option.folderColor })),
  ].map((folder) => [folder.id, folder])).values()]
  const noun = props.noun ?? (kind ? ENTITY_KINDS[kind].noun : props.label ?? label.replace(/で絞り込む.*$|(?:を変更する|を変える)$|を選ぶ$/, ''))
  const candidatesNotice = props.candidatesStatus === 'loading' ? <ListState kind="loading" /> : props.candidatesStatus === 'forbidden' ? <ListState kind="forbidden" title={`${noun}を見る権限がありません`} /> : props.candidatesStatus === 'error' ? <ListState kind="error" title={`${noun}を読み込めませんでした`} onRetry={props.onRetryCandidates} /> : undefined
  const common = {
    windowIcon: props.windowIcon ?? (kind ? ENTITY_KINDS[kind].icon : undefined), icon: props.fieldIcon, kind, folderAccountId: props.accountId, compact: props.compact, label, ariaLabel: label, noun, items, candidatesStatus: fixedChosen ? 'ready' : props.candidatesStatus, createHref: kind && props.candidatesStatus !== 'forbidden' ? ENTITY_KINDS[kind].createHref : undefined, createLabel: kind ? ENTITY_KINDS[kind].createLabel : undefined, folders: localFolders,
    disabled, disabledReason: props.disabledReason, lockedReason: props.lockedReason, readOnly, invalid: Boolean(error) || invalid, id,
    confirmLabel: props.confirmLabel, placeholder: props.placeholder ?? options.find((option) => option.value === '')?.label ?? `${noun}を選ぶ`,
    // 固定の項目を渡さない欄は、候補を読み終えるまで・読めなかった時に窓の候補を知らせに替えて確定を押せなくする。
    state: loading ? <p role="status">読み込んでいます。</p> : props.candidatesFixed ? false : candidatesNotice,
    // 固定の項目がある欄は知らせを一覧の下に出す。false は「一覧を知らせに替えない」の印（権限なしの既定の知らせにも替えない）。
    listFooter: props.candidatesFixed || props.listNotice ? <>{props.candidatesFixed ? candidatesNotice : null}{props.listNotice}</> : undefined,
    describedBy: [props['aria-describedby'], error ? errorId : undefined].filter(Boolean).join(' ') || undefined, defaultOpen: props.defaultOpen, valuePrefix: props.valuePrefix, hideSelectedMeta: props.hideSelectedMeta, actionHidden: props.actionHidden,
  }
  const defaultValue = props.values === undefined && (options.some(option => option.value === props.value && isAllOption(option)) || (!props.value && /すべて/.test(props.placeholder ?? '')))
  return <div className={[selectStyles.root, selectStyles[size === 'page-size' ? 'pageSize' : size], className].filter(Boolean).join(' ')} style={width ? { width, maxWidth: '100%', flexShrink: 0 } : undefined} data-entity-picker-field data-entity-default={defaultValue || undefined} data-entity-content={size === 'content' || undefined}>
    {name ? <input type="hidden" name={name} value={props.values ? props.values.join(',') : props.value} disabled={disabled} /> : null}
    {props.values !== undefined ? <EntityPickerField key={props.accountId === undefined ? account?.selectedAccountId ?? 'unscoped' : props.accountId ?? 'unscoped'} {...common} multiple value={props.values} onChange={props.onChange} />
      : <EntityPickerField key={props.accountId === undefined ? account?.selectedAccountId ?? 'unscoped' : props.accountId ?? 'unscoped'} {...common} value={props.value} onChange={props.onChange} clearable={props.clearable}
        createAction={props.onCreate ? { onCreate: props.onCreate, label: props.createLabel ?? ((query) => `「${query}」を作る`) } : undefined}
        preview={kind === 'template' ? (item) => item?.id ? <TemplatePreviewPhone templateId={item.id} accountName={previewAccountName} /> : null
          : kind === 'form' ? (item) => item?.id ? <FormPreviewPhone formId={item.id} accountId={props.accountId === undefined ? account?.selectedAccountId : props.accountId} accountName={previewAccountName} /> : null : undefined} />}
    {error ? <p className={selectStyles.error} id={errorId} role="alert">{error}</p> : null}
  </div>
}
