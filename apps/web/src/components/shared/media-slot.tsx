'use client'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { FileAudio,File as FileIcon,FileUp,ImagePlus,Loader,Images } from 'lucide-react'
import {
useCallback,
useEffect,
useRef,
useState,
type ButtonHTMLAttributes,
type ClipboardEvent,
type DragEvent,
type MouseEvent,
type ReactNode,
type RefObject,
} from 'react'
import { joinDescribedBy,useFieldContext } from './field-context'
import HelpTip from './help-tip'
import Button from './button'
import MediaThumbnail from './media-thumbnail'
import { usePermissionLockTip } from './permission-lock-tip'
import styles from './media-slot.module.css'
export { MediaLimitNote } from './media-slot-limit'


/**
 * 画像・動画・ファイルの選択欄。印・選択元のボタン・ドロップ案内・形式と上限を共通で持つ。
 * 選ぶ元と保存先は分け、upload/onFileは呼出側の処理を保つ。
 * 小さい画像枠の失敗は枠外に表示し、画像を入れた後の操作は元のまま保つ。
 */
export type MediaSlotKind = 'image' | 'video' | 'audio' | 'file'

const NOUN: Record<MediaSlotKind, string> = { image: '画像', video: '動画', audio: '音声', file: 'ファイル' }

const FORMAT_NAMES: Record<string, string> = {
  '.jpg': 'JPEG',
  '.jpeg': 'JPEG',
  'image/jpeg': 'JPEG',
  'image/jpg': 'JPEG',
  'image/png': 'PNG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'image/svg+xml': 'SVG',
  'image/*': '画像',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/*': '動画',
  'audio/mpeg': 'MP3',
  'audio/mp4': 'M4A',
  'audio/x-m4a': 'M4A',
  'audio/*': '音声',
  'application/pdf': 'PDF',
  'text/csv': 'CSV',
}

/** accept の書き方から「JPEG・PNG」のような形式の名前を作る。 */
export function formatNamesOf(accept?: string): string {
  if (!accept) return ''
  const names: string[] = []
  for (const rule of accept.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean)) {
    const name = FORMAT_NAMES[rule] ?? (rule.startsWith('.') ? rule.slice(1).toUpperCase() : '')
    if (name && !names.includes(name)) names.push(name)
  }
  return names.sort((a, b) => ['PNG', 'JPEG', 'GIF', 'WebP', 'MP4', 'MOV', 'MP3', 'M4A', 'PDF', 'CSV'].indexOf(a) - ['PNG', 'JPEG', 'GIF', 'WebP', 'MP4', 'MOV', 'MP3', 'M4A', 'PDF', 'CSV'].indexOf(b)).join('・')
}

/** バイト数を「12.4MB」「800KB」に。 */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024)
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)}MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))}KB`
}

/** 上限の文は、実際に受け付ける形式とバイト数から作る。 */
export function mediaLimitLabel(accept?: string, maxBytes?: number): string {
  return [formatNamesOf(accept), maxBytes ? `${formatBytes(maxBytes)} まで` : ''].filter(Boolean).join('・')
}

/** ファイルが accept に合うか。種類も名前も分からないときは断らない。 */
export function fileMatchesAccept(file: { type?: string; name?: string }, accept?: string): boolean {
  if (!accept) return true
  const type = (file.type || '').toLowerCase()
  const name = (file.name || '').toLowerCase()
  if (!type && !name) return true
  return accept
    .split(',')
    .map((rule) => rule.trim().toLowerCase())
    .filter(Boolean)
    .some((rule) => {
      if (rule.endsWith('/*')) return type.startsWith(rule.slice(0, -1))
      if (rule.startsWith('.')) return name.endsWith(rule)
      return type === rule
    })
}

/** 受け取りの失敗理由。日本語の理由だけを出し、「API error: 500」などの英語は案内文に置き換える。 */
function reasonOf(caught: unknown): string {
  return describeApiFailure(caught, '画像の登録')
}

/** 未指定なら元の素のボタンをそのまま描く。権限の理由だけ共通の吹き出しにつなぐ。 */
function MediaSlotButton({ lockedReason, canPressNow, onClick, onKeyDown, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { lockedReason?: string; canPressNow: () => boolean }) {
  const lock = usePermissionLockTip<HTMLButtonElement>(lockedReason, props['aria-describedby'])
  return <><button {...props} ref={lock.ref} {...lock.handlers} onClick={(event) => {
    if (!canPressNow()) { event.preventDefault(); event.stopPropagation(); return }
    onClick?.(event)
  }} onKeyDown={(event) => { lock.handlers?.onKeyDown(event); if (!event.defaultPrevented) onKeyDown?.(event) }} />{lock.node}</>
}

export interface MediaSlotProps {
  id?: string
  invalid?: boolean
  'aria-describedby'?: string
  /** 何を入れるか。印・言葉・入ったときの見せ方が変わる。 */
  kind?: MediaSlotKind
  /** 太字の題（「メイン画像を追加」など）。読み上げの名前にもなる。 */
  title: string
  /** 今入っているもの（URL）。空なら空の形。 */
  value?: string | null
  /** 入ったときに URL の代わりに見せる名前（動画・ファイル）。 */
  valueName?: string
  /** 入った画像の代わりの文。 */
  previewAlt?: string
  /** 入った画像の収め方。既定は枠いっぱい（cover）。 */
  fit?: 'cover' | 'contain'
  /** input の accept と同じ書き方。 */
  accept?: string
  /** 上限の大きさ（バイト）。超えたら送らずに理由を出す。 */
  maxBytes?: number
  /** 種類ごとに異なる上限を持つ欄。検査は従来の呼出側へ委ねる。 */
  limits?: ReadonlyArray<{ accept: string; maxBytes: number }>
  /** 制限の行を自分で書くとき（「1ファイル10メガバイト以内・JPEG・PNG」など。括弧は部品が付ける）。 */
  /** @deprecated 上限はacceptとmaxBytesから出す。形式以外の説明はhelpへ。 */
  limitText?: string
  help?: ReactNode
  renderTrigger?: (choose: () => void) => ReactNode
  fileInputRef?: RefObject<HTMLInputElement | null>
  onFiles?: (files: File[]) => void
  /** 呼ぶ側の検査。理由を返すと送らない。 */
  validate?: (file: File) => string | Promise<string>
  /** 送り先。返した URL を `onChange` へ渡す。進みは `progress(0〜100)` で知らせる。 */
  upload?: (file: File, progress: (percent: number) => void) => Promise<string>
  /** 入った・消した。 */
  onChange?: (url: string | null) => void
  /** `upload` を渡さないとき、検査を通ったファイルを受け取る。 */
  onFile?: (file: File) => void
  /** 消す。渡さなければ `onChange(null)`。 */
  onRemove?: () => void
  /** false で［消す］を出さない（登録済みで外せないものなど。差し替えはできる）。 */
  removable?: boolean
  /** 入ったときの［差し替える］の文言（リッチメニューの画像は［選び直す］）。 */
  replaceLabel?: string
  /** 入ったときに［差し替える］の後ろへ足す操作（リッチメニューの画像の［範囲を直す］など）。 */
  extraActions?: ReadonlyArray<{ label: string; onClick: () => void }>
  /**
   * 渡すと［登録メディアから選択する］を出す。ふだんの大きさの枠は、枠の中にボタンを置き、枠を押すと選ぶ窓を開く
   * （ファイルは選ぶ窓の中で足す。枠へのドロップは受ける）。小さい枠も空状態は同じ選択ボタンを枠内に置く。
   */
  onMediaPick?: () => void
  /** 選ぶ元。未指定は登録メディアの口があればlibrary、なければdevice。 */
  selectionSource?: 'library' | 'device'
  /** 登録メディアとは別のライブラリを使う場合だけ指定する。 */
  libraryLabel?: string
  /** 端末から選ぶボタンの文言。 */
  chooseLabel?: string
  /** ドロップしたファイルの送り先（`upload`）が登録メディアのとき true。枠の中の説明に出す。 */
  dropsToLibrary?: boolean
  /** 呼ぶ側が持つ取り込み中（`onFile` のとき）。 */
  busy?: boolean
  /** 呼ぶ側が持つ進み（0〜100）。 */
  progress?: number
  /** 呼ぶ側が持つ失敗の理由。 */
  error?: string
  /** 取り込み中が変わったら知らせる（保存を止めるなど）。 */
  onBusyChange?: (busy: boolean) => void
  /** これが変わったら、前の取り込みの返事を反映しない（カード・アカウントの切り替え）。 */
  scope?: string
  /** 読み取りのみ。押せる口を出さない。 */
  readOnly?: boolean
  disabled?: boolean
  /** 隠さず灰色にし、選択・消去・URL・登録メディアの操作を理由付きで拒む。children/renderTrigger の表示は呼ぶ側が持つ。 */
  lockedReason?: string
  /** 値を変える直前と非同期処理の前後で確認する。以前の処理を失効させる時は、その処理が握る callback も false を返すこと。未指定は従来どおり。 */
  canChangeNow?: () => boolean
  /** 小さい所（カルーセルのカードなど）。文字を減らす。 */
  size?: 'regular' | 'compact'
  /** 決まった縦横（「1 / 1」「20 / 13」など）。 */
  aspectRatio?: string
  /** 固定した小さい画像枠では、URL・登録済みの操作を枠の下に置く。 */
  controlsBelow?: boolean
  /** 選択済み画像に操作を重ねない。 */
  previewActionsBelow?: boolean
  framePart?: 'image-frame'
  /** 貼り付け（Cmd+V）でも受ける。 */
  acceptPaste?: boolean
  /** 枠の下に足す補足（URL の入力欄など）。 */
  children?: ReactNode
  'data-testid'?: string
}

export default function MediaSlot({
  id, invalid, 'aria-describedby': saveDescription,
  kind = 'image',
  title,
  value,
  valueName,
  previewAlt,
  fit = 'cover',
  accept,
  maxBytes,
  limits,
  limitText,
  help,
  renderTrigger,
  fileInputRef,
  onFiles,
  validate,
  upload,
  onChange,
  onFile,
  onRemove,
  removable = true,
  replaceLabel = '差し替える',
  extraActions,
  onMediaPick,
  selectionSource,
  libraryLabel,
  chooseLabel,
  dropsToLibrary: _dropsToLibrary = false,
  busy: busyProp,
  progress: progressProp,
  error: errorProp,
  onBusyChange,
  scope,
  readOnly = false,
  disabled = false,
  lockedReason,
  canChangeNow,
  size = 'regular',
  aspectRatio,
  controlsBelow = false,
  previewActionsBelow = false,
  framePart,
  acceptPaste = false,
  children,
  'data-testid': testId,
}: MediaSlotProps) {
  const field = useFieldContext()
  id = id ?? field?.controlId
  invalid = invalid || field?.invalid
  saveDescription = joinDescribedBy(saveDescription, field?.describedBy)
  const permissionBlocked = Boolean(readOnly || disabled || lockedReason || canChangeNow?.() === false)
  const permissionRef = useRef({ blocked: permissionBlocked, epoch: 0, canChangeNow, lockedReason, readOnly, disabled })
  if (permissionRef.current.blocked !== permissionBlocked) permissionRef.current.epoch += 1
  Object.assign(permissionRef.current, { blocked: permissionBlocked, canChangeNow, lockedReason, readOnly, disabled })
  const permissionEpoch = permissionRef.current.epoch
  const hasPermissionGate = lockedReason !== undefined || canChangeNow !== undefined
  const canChange = useCallback(() => {
    // 任意の口が無ければ既存の処理を変えない。口がある処理は古い世代へ戻って再開しない。
    const latest = permissionRef.current
    if (!hasPermissionGate && latest.canChangeNow === undefined && latest.lockedReason === undefined) return true
    return permissionEpoch === latest.epoch && !readOnly && !disabled && !lockedReason && canChangeNow?.() !== false
      && !latest.readOnly && !latest.disabled && !latest.lockedReason && latest.canChangeNow?.() !== false
  }, [hasPermissionGate, permissionEpoch, readOnly, disabled, lockedReason, canChangeNow])
  const inputRef = useRef<HTMLInputElement>(null)
  const dragCount = useRef(0)
  const gen = useRef(0)
  const alive = useRef(true)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const busyChange = useRef(onBusyChange)
  busyChange.current = onBusyChange
  const [drag, setDrag] = useState<'idle' | 'active' | 'reject'>('idle')
  const [ownBusy, setOwnBusy] = useState(false)
  const [ownProgress, setOwnProgress] = useState<number | null>(null)
  const [ownError, setOwnError] = useState('')
  /** ファイルを受け取る口があるか。無ければ URL・登録メディアだけの形。 */
  const canFile = Boolean(upload || onFile || onFiles)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      gen.current += 1
      busyChange.current?.(false)
    }
  }, [])

  // 取り込み中に外から値が変わった（URL を手で入れた・ほかで選んだ）ら、遅れて返る取り込みは捨てる。
  const busyRef = useRef(false)
  const firstValue = useRef(true)
  useEffect(() => {
    if (firstValue.current) {
      firstValue.current = false
      return
    }
    if (!busyRef.current) return
    gen.current += 1
    busyRef.current = false
    setOwnBusy(false)
    setOwnProgress(null)
    busyChange.current?.(false)
  }, [value])

  // 場所（カード・アカウント）が変わったら、前の取り込みの失敗の理由は消す。
  useEffect(() => {
    setOwnError('')
  }, [scope])

  const busy = Boolean(busyProp) || ownBusy
  const progress = progressProp ?? ownProgress
  const error = errorProp || ownError
  const interactive = !readOnly && !disabled && !busy && canFile && !permissionBlocked
  const compact = size === 'compact'
  const noun = NOUN[kind]
  const formats = formatNamesOf(accept)
  const legacyMax = limitText?.match(/([\d.]+)\s*(?:MB|MiB|メガバイト)/)?.[1]
  const limit = mediaLimitLabel(accept, maxBytes ?? (legacyMax ? Number(legacyMax) * 1024 * 1024 : undefined))
  const extraHelp = help ?? (limitText && !legacyMax ? limitText : undefined)

  const setBusy = useCallback((next: boolean) => {
    busyRef.current = next
    setOwnBusy(next)
    busyChange.current?.(next)
  }, [])

  useEffect(() => {
    if (!hasPermissionGate || !permissionBlocked) return
    gen.current += 1
    dragCount.current = 0
    setDrag('idle')
    setBusy(false)
    setOwnProgress(null)
  }, [hasPermissionGate, permissionBlocked, setBusy])

  const send = useCallback(
    async (file: File, ticket: number, sendFile: NonNullable<MediaSlotProps['upload']>) => {
      const requestedScope = scopeRef.current
      setOwnProgress(null)
      setBusy(true)
      try {
        const url = await sendFile(file, (percent) => {
          if (ticket === gen.current && alive.current && canChange()) setOwnProgress(Math.min(100, Math.max(0, Math.round(percent))))
        })
        if (ticket !== gen.current || !alive.current || !canChange()) return
        if (scopeRef.current !== requestedScope) {
          setOwnError(`編集中の場所が変わったため、${NOUN[kind]}を反映しませんでした。選び直してください。`)
          return
        }
        onChange?.(url)
      } catch (caught) {
        if (ticket !== gen.current || !alive.current || !canChange()) return
        setOwnError(reasonOf(caught) || `${NOUN[kind]}を取り込めませんでした。もう一度選んでください。`)
      } finally {
        if (ticket === gen.current && alive.current) {
          setBusy(false)
          setOwnProgress(null)
        }
      }
    },
    [kind, onChange, setBusy, canChange],
  )

  const take = useCallback(
    (file: File) => {
      if (readOnly || disabled || !canChange()) return
      setOwnError('')
      if (!fileMatchesAccept(file, accept)) {
        setOwnError(formats ? `${formats} の${noun}を選んでください` : `この${noun}は入れられません`)
        return
      }
      if (maxBytes && file.size > maxBytes) {
        setOwnError(`${noun}が大きすぎます（${formatBytes(file.size)}）`)
        return
      }
      const ticket = ++gen.current
      const start = (reason: string) => {
        if (ticket !== gen.current || !alive.current || !canChange()) return
        if (reason) {
          setOwnError(reason)
          return
        }
        if (!upload) {
          onFile?.(file)
          return
        }
        void send(file, ticket, upload)
      }
      // 検査が同期なら、その場で送り始める（続けて選んだ順を崩さない）。
      const checked = validate ? validate(file) : ''
      if (typeof checked === 'string') start(checked)
      else void checked.then(start, () => start(`この${noun}は入れられません`))
    },
    [accept, disabled, formats, maxBytes, noun, onFile, readOnly, upload, validate, send, canChange],
  )

  const openPicker = () => {
    if (interactive && canChange()) inputRef.current?.click()
  }

  const clear = () => {
    if (!canChange()) return
    gen.current += 1
    if (ownBusy) setBusy(false)
    setOwnProgress(null)
    setOwnError('')
    if (onRemove) onRemove()
    else onChange?.(null)
  }

  const checkDrag = (event: DragEvent) => {
    event.preventDefault()
    if (!interactive || !canChange()) return
    if (event.type === 'dragenter') dragCount.current += 1
    const items = [...(event.dataTransfer?.items ?? [])].filter((item) => item.kind === 'file')
    const ok = items.every((item) => {
      const file = item.getAsFile()
      return fileMatchesAccept({ type: file?.type || item.type, name: file?.name }, accept)
    })
    setDrag(ok ? 'active' : 'reject')
  }
  const leaveDrag = (event: DragEvent) => {
    event.preventDefault()
    dragCount.current = Math.max(0, dragCount.current - 1)
    if (dragCount.current === 0) setDrag('idle')
  }
  const drop = (event: DragEvent) => {
    event.preventDefault()
    dragCount.current = 0
    setDrag('idle')
    if (!interactive || !canChange()) return
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (onFiles) onFiles(files)
    else if (files[0]) void take(files[0])
  }
  const paste = (event: ClipboardEvent) => {
    if (!acceptPaste || readOnly || disabled || !canChange()) return
    const item = [...(event.clipboardData?.items ?? [])].find((entry) => entry.kind === 'file' || entry.type.startsWith(`${kind}/`))
    const file = item?.getAsFile()
    if (file) {
      event.preventDefault()
      void take(file)
    }
  }

  const filled = Boolean(value) && !busy
  const state = busy
    ? 'busy'
    : drag === 'active'
      ? 'drag'
      : drag === 'reject' || error
        ? 'error'
        : filled
          ? 'filled'
          : 'empty'

  const stop = (event: MouseEvent) => event.stopPropagation()

  /** ふだんの大きさの枠で登録メディアから選べるとき：枠の中にボタンを置き、枠を押すと選ぶ窓を開く。 */
  const mediaFirst = (selectionSource ?? (onMediaPick ? 'library' : 'device')) === 'library' && Boolean(onMediaPick) && !readOnly
  const pickMedia = (event: MouseEvent) => { stop(event); if (canChange()) onMediaPick?.() }
  const links =
    !readOnly && !busy && onMediaPick && selectionSource !== 'device' && (!mediaFirst || filled) ? (
      <span className={styles.links}>
        <Button lockedReason={lockedReason} variant="text" size={controlsBelow ? "compact" : "inline"} textTone="accent" type="button" disabled={disabled || permissionBlocked} onClick={pickMedia}>
          <Images size={14} aria-hidden="true" />{libraryLabel ?? '登録メディアから選択する'}
        </Button>
      </span>
    ) : null

  const filledActions = readOnly ? null : (
    <span className={styles.actions}>
      {canFile ? (
        <MediaSlotButton lockedReason={lockedReason} canPressNow={canChange} type="button" className={styles.pill} disabled={disabled || permissionBlocked} onClick={(event) => { stop(event); openPicker() }}>
          {replaceLabel}
        </MediaSlotButton>
      ) : null}
      {extraActions?.map((action) => (
        <MediaSlotButton key={action.label} lockedReason={lockedReason} canPressNow={canChange} type="button" className={styles.pill} disabled={disabled || permissionBlocked} onClick={(event) => { stop(event); action.onClick() }}>
          {action.label}
        </MediaSlotButton>
      ))}
      {removable ? (
        <MediaSlotButton lockedReason={lockedReason} canPressNow={canChange} type="button" className={styles.pill} disabled={disabled || permissionBlocked} onClick={(event) => { stop(event); clear() }}>
          削除する
        </MediaSlotButton>
      ) : null}
    </span>
  )

  let body: ReactNode
  if (busy) {
    body = (
      <span className={styles.center} role="status">
        <Loader aria-hidden="true" className={styles.spin} />
        <span className={styles.title}>{progress == null ? 'アップロード中…' : `アップロード中… ${progress}%`}</span>
        {compact ? null : <span className={styles.desc}>アップロードが終わるまでお待ちください</span>}
      </span>
    )
  } else if (filled && drag === 'idle') {
    body = (
      <>
        {kind === 'image' ? (
          <span className={styles.preview} data-fit={fit}>
            <MediaThumbnail key={value} kind="image" size="compact" src={value ?? ''} alt={previewAlt ?? title.replace(/を追加$/, '')} failedLabel="画像を表示できません" />
          </span>
        ) : kind === 'video' ? (
          <video className={styles.preview} data-fit={fit} src={value ?? ''} preload="metadata" muted aria-label={previewAlt ?? valueName ?? noun} />
        ) : (
          <span className={styles.center}>
            {kind === 'audio' ? <FileAudio aria-hidden="true" className={styles.icon} /> : <FileIcon aria-hidden="true" className={styles.icon} />}
            <span className={styles.fileName} title={valueName ?? value ?? ''}>{valueName ?? value}</span>
          </span>
        )}
        {!previewActionsBelow ? filledActions : null}
        {error && !controlsBelow ? <span className={styles.filledError} role="alert">{error}</span> : null}
      </>
    )
  } else {
    body = readOnly || (!canFile && !mediaFirst) ? (
      <span className={styles.center}>{kind === 'image' ? <ImagePlus aria-hidden="true" className={styles.icon} /> : <FileUp aria-hidden="true" className={styles.icon} />}<span className={styles.title}>{readOnly ? `${noun}はありません` : title}</span>{limit ? <span className={styles.desc}>（{limit}）</span> : null}</span>
    ) : (
      <MediaSlotPrompt kind={kind} source={mediaFirst ? 'library' : 'device'}
        chooseLabel={chooseLabel} libraryLabel={libraryLabel} narrow={controlsBelow} limit={limit} limits={limits} canDrop={canFile} dropsToLibrary={_dropsToLibrary}
        disabled={disabled || permissionBlocked || (!mediaFirst && !interactive)} lockedReason={lockedReason}
        onPick={(event) => { stop(event); if (!canChange()) return; if (mediaFirst) onMediaPick?.(); else openPicker() }}
        error={controlsBelow ? undefined : drag === 'reject' ? (formats ? `${formats} の${noun}を選んでください` : `この${noun}は入れられません`) : error}
      />
    )
  }

  const picker = (
        <input
          ref={(node) => { inputRef.current = node; if (fileInputRef) fileInputRef.current = node }}
          type="file"
          multiple={Boolean(onFiles)}
          accept={accept}
          disabled={!interactive}
          tabIndex={-1}
          aria-hidden="true"
          aria-label={`${title}（ファイル）`}
          className={styles.input}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            // 同じファイルを選び直せるよう、毎回空に戻す。
            event.target.value = ''
            if (!canChange()) return
            if (onFiles) onFiles(files)
            else if (files[0]) void take(files[0])
          }}
        />
  )
  if (renderTrigger) return <>{renderTrigger(openPicker)}{picker}{error ? <p className="text-caption" role="alert">{error}</p> : null}</>

  return (
    <div id={id} className={styles.root} data-has-help={extraHelp ? true : undefined} data-controls-below={controlsBelow || undefined} data-preview-actions-below={previewActionsBelow || undefined} data-testid={testId} aria-invalid={invalid || undefined} aria-describedby={saveDescription}>
      {extraHelp ? <HelpTip className={styles.help} label={`${title}の補足`}>{extraHelp}</HelpTip> : null}
      <div
        role="group"
        aria-label={title}
        aria-busy={busy || undefined}
        aria-invalid={invalid || state === 'error' || undefined}
        data-input-field
        data-design-node="Z7vd2"
        data-media-slot=""
        data-shared-part={framePart}
        data-image-frame={framePart === 'image-frame' || undefined}
        data-state={state}
        data-size={size}
        data-kind={kind}
        data-readonly={readOnly || undefined}
        data-disabled={disabled || (hasPermissionGate && permissionBlocked) || undefined}
        className={styles.frame}
        style={aspectRatio && (filled || readOnly) ? { aspectRatio } : undefined}
        tabIndex={acceptPaste && interactive ? -1 : undefined}
        onClick={() => {
          if (filled) return
          if (mediaFirst) { if (canChange() && !busy && !disabled) onMediaPick?.() }
          else openPicker()
        }}
        data-file={canFile || mediaFirst || undefined}
        onDragEnter={checkDrag}
        onDragOver={checkDrag}
        onDragLeave={leaveDrag}
        onDrop={drop}
        onPaste={paste}
      >
        {body}
        {picker}
      </div>
      {previewActionsBelow && filled && !busy && drag === 'idle' ? filledActions : null}
      {controlsBelow && !readOnly && (error || drag === 'reject') ? <span className={styles.reason} role="alert">{error || (formats ? `${formats} の${noun}を選んでください` : `この${noun}は入れられません`)}</span> : null}
      {/* 説明と上限は枠の中（絵 J60utH・e875x・D6fh3）。枠の下は「登録メディアから選択する」だけを左にそろえて置く。 */}
      {controlsBelow && drag === 'idle' ? links : null}
      {children}
    </div>
  )
}


/** 選ぶ元にかかわらず、印・操作・ドロップ案内・上限を同じ形で並べる。 */
function MediaSlotPrompt({ kind = 'file', source = 'device', chooseLabel, libraryLabel, narrow, dropsToLibrary, onPick, disabled, lockedReason, limit, limits, canDrop = true, error }: {
  kind?: MediaSlotKind; source?: 'library' | 'device'; chooseLabel?: string; libraryLabel?: string; narrow?: boolean; dropsToLibrary?: boolean
  onPick: (event: MouseEvent<HTMLButtonElement>) => void; disabled?: boolean; lockedReason?: string
  limit?: string; limits?: MediaSlotProps['limits']; canDrop?: boolean; error?: ReactNode
}) {
  return <span className={styles.center}>
    {kind === 'image' ? <ImagePlus aria-hidden="true" className={styles.promptIcon} /> : <FileUp aria-hidden="true" className={styles.promptIcon} />}
    {error ? <span className={styles.reason} role="alert">{error}</span> : null}
    <Button data-input-hit presentation={narrow ? 'media-slot' : undefined} type="button" lockedReason={lockedReason} disabled={disabled} onClick={onPick}>
      {source === 'library' ? libraryLabel ?? '登録メディアから選択する' : chooseLabel ?? `${NOUN[kind]}を選ぶ`}
    </Button>
    {canDrop ? <span className={`${styles.desc} ${styles.dropHint}`} title={dropsToLibrary ? 'ドロップしたファイルは登録メディアに入れてから使います' : undefined}>ファイルをドロップしても<br />入れられます</span> : null}
    {limits?.length ? <span className={styles.limitList}>
      {limits.map(item => <span key={item.accept} title={mediaLimitLabel(item.accept, item.maxBytes)} className={`${styles.desc} ${styles.limit}`}>（{mediaLimitLabel(item.accept, item.maxBytes)}）</span>)}
    </span> : limit ? <span className={`${styles.desc} ${styles.limit}`} title={limit}>{`（${limit}）`}</span> : null}
  </span>
}
