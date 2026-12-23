import { statusLabel } from '@/lib/status-labels'
import { CHAT_SUPPORT_STATUS, CHAT_SUPPORT_STATUS_ORDER, type ChatSupportStatus } from '@line-crm/shared'
import React, { type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import StatusBadge, { type StatusBadgeTone } from './status-badge'
import type { SelectOption } from './select-types'
import TruncatedText from './truncated-text'
import styles from './status-pill.module.css'

export type SupportStatus = ChatSupportStatus
export const SUPPORT_STATUS_ORDER = CHAT_SUPPORT_STATUS_ORDER
export const SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = Object.fromEntries(SUPPORT_STATUS_ORDER.map(key => [key, CHAT_SUPPORT_STATUS[key].label])) as Record<SupportStatus, string>
export const SUPPORT_STATUS_TONES: Record<SupportStatus, StatusBadgeTone> = Object.fromEntries(SUPPORT_STATUS_ORDER.map(key => [key, CHAT_SUPPORT_STATUS[key].tone])) as Record<SupportStatus, StatusBadgeTone>

export interface SupportMarkLike {
  id?: string | null
  name: string
  color?: string | null
}

export type SupportMarkAppearance =
  | { kind: 'tone'; tone: StatusBadgeTone; dotColor: string }
  | { kind: 'custom'; dot: string; bg: string; ink: string; dotColor: string }

type Rgb = [number, number, number]

function parseHexRgb(raw?: string | null): Rgb | null {
  const match = /^#?([0-9a-f]{6})$/i.exec((raw ?? '').trim())
  if (!match) return null
  const hex = match[1]
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ]
}

function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0')).join('')}`
}

function relativeLuminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((value) => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
}

function rgbContrast(left: Rgb, right: Rgb): number {
  const a = relativeLuminance(left)
  const b = relativeLuminance(right)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** 2つの16進カラー間のコントラスト比（WCAG 2.1）。 */
export function supportPillContrastRatio(foreground: string, background: string): number {
  const fg = parseHexRgb(foreground)
  const bg = parseHexRgb(background)
  if (!fg || !bg) return 1
  return rgbContrast(fg, bg)
}

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h / 6, s, l]
}

function hslToRgb([h, s, l]: [number, number, number]): Rgb {
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const hue2rgb = (p: number, q: number, tInput: number) => {
    let t = tInput
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ]
}

function darkenForContrast(rgb: Rgb, bg: Rgb, minRatio: number): Rgb {
  if (rgbContrast(rgb, bg) >= minRatio) return rgb
  const [h, s, l] = rgbToHsl(rgb)
  let lo = 0
  let hi = l
  for (let step = 0; step < 24; step += 1) {
    const mid = (lo + hi) / 2
    const candidate = hslToRgb([h, s, mid])
    if (rgbContrast(candidate, bg) >= minRatio) lo = mid
    else hi = mid
  }
  return hslToRgb([h, s, lo])
}

/**
 * 対応マークの表示色を解決する（DBや初期値は変えず、表示時に決める）。
 * - 初めからある3つのマーク（未対応・対応中・解決済/対応済み）で、店が色を変えていない初期値のままなら受信箱と同じトーンで出す。
 * - 店が選んだ自由な色はそのまま活かし、薄い地と4.5:1以上で読める文字色を計算する。
 */
export function resolveSupportMarkAppearance(mark: SupportMarkLike): SupportMarkAppearance {
  const name = mark.name.trim()
  const rgb = parseHexRgb(mark.color)
  const hex = rgb ? rgbToHex(rgb).toUpperCase() : null

  if (!rgb || !hex) {
    return { kind: 'tone', tone: 'neutral', dotColor: CHAT_SUPPORT_STATUS.on_hold.color }
  }
  if (name === '未対応' && (hex === '#F59E0B' || hex === '#EF4444')) {
    return { kind: 'tone', tone: 'danger', dotColor: CHAT_SUPPORT_STATUS.unread.color }
  }
  if (name === '対応中' && (hex === '#3B82F6' || hex === '#F97316')) {
    return { kind: 'tone', tone: 'warning', dotColor: CHAT_SUPPORT_STATUS.in_progress.color }
  }
  if ((name === '解決済' || name === '対応済み') && (hex === '#10B981' || hex === '#16A34A')) {
    return { kind: 'tone', tone: 'success', dotColor: CHAT_SUPPORT_STATUS.resolved.color }
  }

  const bg: Rgb = [
    Math.round(rgb[0] * 0.12 + 255 * 0.88),
    Math.round(rgb[1] * 0.12 + 255 * 0.88),
    Math.round(rgb[2] * 0.12 + 255 * 0.88),
  ]
  const ink = darkenForContrast(rgb, bg, 4.8)
  const dot = darkenForContrast(rgb, bg, 2.0)
  const dotHex = rgbToHex(dot)
  return {
    kind: 'custom',
    dot: dotHex,
    bg: rgbToHex(bg),
    ink: rgbToHex(ink),
    dotColor: dotHex,
  }
}

/** 会話の対応状況（未対応・対応中・保留・対応済み）を共通 StatusBadge で描く。 */
export function SupportStatusBadge({
  status,
  ...props
}: Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & { status: SupportStatus }) {
  const normalized: SupportStatus = Object.prototype.hasOwnProperty.call(SUPPORT_STATUS_LABELS, status)
    ? status
    : 'resolved'
  return (
    <StatusBadge tone={SUPPORT_STATUS_TONES[normalized]} {...props}>
      {SUPPORT_STATUS_LABELS[normalized]}
    </StatusBadge>
  )
}

/** 店が自由に作れる対応マークを StatusBadge と同じ形で描く（マーク名は言い換えない）。 */
export function SupportMarkBadge({
  mark,
  style,
  ...props
}: Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & { mark: SupportMarkLike }) {
  const appearance = resolveSupportMarkAppearance(mark)
  if (appearance.kind === 'tone') {
    return (
      <StatusBadge tone={appearance.tone} style={style} {...props}>
        <TruncatedText value={mark.name} />
      </StatusBadge>
    )
  }
  const customStyle = {
    '--status-dot': appearance.dot,
    '--status-bg': appearance.bg,
    '--status-ink': appearance.ink,
    ...style,
  } as CSSProperties
  return (
    <StatusBadge tone="neutral" style={customStyle} {...props}>
      <TruncatedText value={mark.name} />
    </StatusBadge>
  )
}

/** 選ぶ欄の候補・選択値に渡す対応マークの札。 */
export function supportMarkPill(mark: SupportMarkLike, suffix?: string): ReactNode {
  if (!suffix) return <SupportMarkBadge mark={mark} />
  return (
    <span className={styles.withSuffix} data-support-mark-with-suffix="">
      <SupportMarkBadge mark={mark} />
      <span className={styles.suffix} data-support-mark-suffix="">{suffix}</span>
    </span>
  )
}

/** 対応状況を選ぶ Select 用の候補。絞り込みの「すべて」や未選択の案内文は札にしない。 */
export function supportStatusSelectOptions(extra?: { includeAll?: string; placeholder?: string }): SelectOption[] {
  const head: SelectOption[] = []
  if (extra?.includeAll !== undefined) head.push({ value: 'all', label: extra.includeAll })
  if (extra?.placeholder !== undefined) head.push({ value: '', label: extra.placeholder })
  return [
    ...head,
    ...SUPPORT_STATUS_ORDER.map((status) => ({
      value: status,
      label: SUPPORT_STATUS_LABELS[status],
      tone: SUPPORT_STATUS_TONES[status],
      pill: <SupportStatusBadge status={status} />,
    })),
  ]
}

/** 状態は色の点と文字の両方で伝える。 */
export function StatusDot({ tone = 'neutral', color }: { tone?: StatusBadgeTone; color?: string | null }) {
  return <span className={styles.dot} data-tone={tone} style={color ? { backgroundColor: color } : undefined} aria-hidden="true" />
}

/** ③：対応状況は色の点・薄い地・濃い文字の丸い札。 */
export default function StatusPill({ children, tone = 'neutral', color, ...props }: Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'color' | 'className'> & {
  children: ReactNode
  tone?: StatusBadgeTone
  color?: string | null
}) {
  return <span className={styles.pill} {...props} data-status-pill="" data-tone={tone}>
    <StatusDot tone={tone} color={color} />
    {typeof children === 'string' ? <TruncatedText className={styles.name} value={statusLabel(children)} /> : <span className={styles.name}>{children}</span>}
  </span>
}
