'use client'
import type { Area } from './area-types'
export type { Area } from './area-types'

import { intentLabelOf } from '@/components/rich-menus/area-properties'
import { isAreaActionConfigured } from '@/components/rich-menus/action-drafts'
import Notice from '@/components/shared/notice'
import { RICH_MENU_DIMENSIONS } from '@line-crm/shared'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AreaIcon } from './area-icon'
import styles from './canvas-v8.module.css'
export { AreaIcon } from './area-icon'

const SNAP_PX = 4
const MIN_AREA = 20

type DragState =
  | { mode: 'create'; startX: number; startY: number; curX: number; curY: number }
  | {
      mode: 'move'
      areaId: string
      original: Area
      startX: number
      startY: number
    }
  | {
      mode: 'resize'
      areaId: string
      original: Area
      handle: string
      startX: number
      startY: number
    }
  | null

type Props = {
  areas: Area[]
  size: 'large' | 'compact'
  imageUrl: string | null
  selectedAreaId: string | null
  onSelectArea: (id: string | null) => void
  onAddArea: (area: Area) => void
  onUpdateArea: (id: string, patch: Partial<Area>) => void
  onDeleteArea: (id: string) => void
  preview?: boolean
  onPreviewAction?: (area: Area) => void
  appearance?: 'default' | 'v8'
  /** 作成画面が持つ面一覧と重複させない。 */
  showAreaList?: boolean
  showTools?: boolean
  /** 拡大の切り替えの帯を出す。既定は showTools と同じ。 */
  showZoom?: boolean
  /** 画像の幅の上限（px）。渡すと、置き場の幅に合わせてこの幅まで縮める。 */
  maxWidth?: number
  /** 画像の高さの上限（px）。右の一覧の高さへそろえるときに渡す。 */
  maxHeight?: number
}

function snap(value: number, others: number[]): number {
  for (const o of others) {
    if (Math.abs(value - o) < SNAP_PX) return o
  }
  return value
}

/** 読み上げと一覧で使う名前。未命名なら動きの名前、動きも未設定なら位置から通し番号を振る。 */
export function areaDisplayName(area: Area, index: number): string {
  return area.label?.trim() || (isAreaActionConfigured(area) ? intentLabelOf(area) : `${index + 1}番目のボタン`)
}

function isOverlapping(a: Area, others: Area[]): boolean {
  return others.some((b) => {
    if (b.id === a.id) return false
    return !(
      a.boundsX + a.boundsWidth <= b.boundsX ||
      b.boundsX + b.boundsWidth <= a.boundsX ||
      a.boundsY + a.boundsHeight <= b.boundsY ||
      b.boundsY + b.boundsHeight <= a.boundsY
    )
  })
}

export function CanvasEditor({
  areas,
  size,
  imageUrl,
  selectedAreaId,
  onSelectArea,
  onAddArea,
  onUpdateArea,
  onDeleteArea,
  preview = false,
  onPreviewAction,
  appearance = 'default',
  showAreaList = true,
  showTools = true,
  showZoom,
  maxWidth,
  maxHeight,
}: Props) {
  const canvasRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const dims = RICH_MENU_DIMENSIONS[size]
  const [scale, setScale] = useState(appearance === 'v8' ? 0.24 : 0.3)
  const [drag, setDrag] = useState<DragState>(null)
  /** 上限に当たったときの知らせ。**`alert` の代わりに画面へ残す。** */
  const [limitNotice, setLimitNotice] = useState('')

  useEffect(() => {
    if (appearance !== 'v8' || (showTools && maxWidth === undefined && maxHeight === undefined)) return
    const viewport = viewportRef.current
    if (!viewport) return
    const fit = () => {
      const width = viewport.getBoundingClientRect().width
      if (width <= 0) return
      // 採用案 Wmch0：置き場の幅いっぱい、maxWidth・maxHeight（右の面一覧の高さ）まで。
      if (maxWidth !== undefined || maxHeight !== undefined) {
        const widthScale = (maxWidth !== undefined ? Math.min(width, maxWidth) : width) / dims.width
        const heightScale = maxHeight !== undefined ? maxHeight / dims.height : Infinity
        setScale(Math.min(widthScale, heightScale))
      }
      // 絵（・）：画像は左右に 22 ずつ空けて、幅は 600 まで（1152 の板で 480）。
      else setScale(Math.min(width - 44, 600) / dims.width)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [appearance, showTools, dims.width, dims.height, maxWidth, maxHeight])

  function toImageCoord(clientX: number, clientY: number) {
    // 描画前は ref がまだ無い。非null断言の代わりに原点へ倒す。
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return {
      x: Math.round((clientX - rect.left) / scale),
      y: Math.round((clientY - rect.top) / scale),
    }
  }

  function clampX(x: number, w: number) {
    return Math.max(0, Math.min(dims.width - w, x))
  }
  function clampY(y: number, h: number) {
    return Math.max(0, Math.min(dims.height - h, y))
  }

  function handleCanvasMouseDown(e: React.MouseEvent) {
    if (preview) return
    if (e.target !== canvasRef.current) return
    const { x, y } = toImageCoord(e.clientX, e.clientY)
    setDrag({ mode: 'create', startX: x, startY: y, curX: x, curY: y })
    onSelectArea(null)
  }

  function handleAreaMouseDown(e: React.MouseEvent, area: Area) {
    e.stopPropagation()
    if (preview) {
      onPreviewAction?.(area)
      return
    }
    onSelectArea(area.id)
    const { x, y } = toImageCoord(e.clientX, e.clientY)
    setDrag({ mode: 'move', areaId: area.id, original: area, startX: x, startY: y })
  }

  function handleHandleMouseDown(e: React.MouseEvent, area: Area, handle: string) {
    e.stopPropagation()
    if (preview) return
    const { x, y } = toImageCoord(e.clientX, e.clientY)
    setDrag({
      mode: 'resize',
      areaId: area.id,
      original: area,
      handle,
      startX: x,
      startY: y,
    })
  }

  // Window 全体に mousemove / mouseup を貼って drag を追跡
  useEffect(() => {
    if (!drag) return
    function onMove(e: MouseEvent) {
      const { x, y } = toImageCoord(e.clientX, e.clientY)
      if (!drag) return
      if (drag.mode === 'create') {
        setDrag({ ...drag, curX: x, curY: y })
        return
      }
      if (drag.mode === 'move') {
        const o = drag.original
        const dx = x - drag.startX
        const dy = y - drag.startY
        const otherXs = areas
          .filter((a) => a.id !== drag.areaId)
          .flatMap((a) => [a.boundsX, a.boundsX + a.boundsWidth])
        const otherYs = areas
          .filter((a) => a.id !== drag.areaId)
          .flatMap((a) => [a.boundsY, a.boundsY + a.boundsHeight])
        const newX = snap(clampX(o.boundsX + dx, o.boundsWidth), otherXs)
        const newY = snap(clampY(o.boundsY + dy, o.boundsHeight), otherYs)
        onUpdateArea(o.id, { boundsX: newX, boundsY: newY })
        return
      }
      if (drag.mode === 'resize') {
        const o = drag.original
        const dx = x - drag.startX
        const dy = y - drag.startY
        let { boundsX, boundsY, boundsWidth, boundsHeight } = o
        if (drag.handle.includes('e')) {
          boundsWidth = Math.max(MIN_AREA, o.boundsWidth + dx)
        }
        if (drag.handle.includes('s')) {
          boundsHeight = Math.max(MIN_AREA, o.boundsHeight + dy)
        }
        if (drag.handle.includes('w')) {
          boundsX = Math.min(o.boundsX + o.boundsWidth - MIN_AREA, o.boundsX + dx)
          boundsWidth = o.boundsX + o.boundsWidth - boundsX
        }
        if (drag.handle.includes('n')) {
          boundsY = Math.min(o.boundsY + o.boundsHeight - MIN_AREA, o.boundsY + dy)
          boundsHeight = o.boundsY + o.boundsHeight - boundsY
        }
        boundsX = clampX(boundsX, boundsWidth)
        boundsY = clampY(boundsY, boundsHeight)
        boundsWidth = Math.min(dims.width - boundsX, boundsWidth)
        boundsHeight = Math.min(dims.height - boundsY, boundsHeight)
        onUpdateArea(o.id, { boundsX, boundsY, boundsWidth, boundsHeight })
        return
      }
    }
    function onUp(e: MouseEvent) {
      if (!drag) return
      if (drag.mode === 'create') {
        const { x, y } = toImageCoord(e.clientX, e.clientY)
        const w = Math.abs(x - drag.startX)
        const h = Math.abs(y - drag.startY)
        if (w >= MIN_AREA && h >= MIN_AREA) {
          /*
            LINEの上限（1ページに20個）を先に止める。超えて足すと、保存や
            登録のときに断られる。**`alert` では出さない**——見た目が
            ブラウザ任せで、画像比較にも写らない。画面に文で残す。
          */
          if (areas.length >= 20) {
            setLimitNotice('1つのページに置けるボタンは20個までです（LINEの決まり）。')
          } else {
            setLimitNotice('')
            onAddArea({
              id: typeof crypto !== 'undefined' && 'randomUUID' in crypto
                ? crypto.randomUUID()
                : `area-${Math.random().toString(36).slice(2, 10)}`,
              boundsX: clampX(Math.min(drag.startX, x), w),
              boundsY: clampY(Math.min(drag.startY, y), h),
              boundsWidth: w,
              boundsHeight: h,
              actionType: 'message',
              actionData: { text: '' },
              intent: 'text',
              label: '',
              tagIds: [],
              scoreChange: null,
            })
          }
        }
      }
      setDrag(null)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    // areas / dims / scale を deps に入れると drag 中に再アタッチされて挙動が崩れる。
    // toImageCoord は ref 経由なので OK。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag])

  // キーボード操作
  useEffect(() => {
    if (!selectedAreaId || preview) return
    function onKey(e: KeyboardEvent) {
      const target = e.target instanceof HTMLElement ? e.target : null
      const tag = target?.tagName
      // INPUT/TEXTAREA/SELECT に focus がある間は area 操作を無効化
      // (右パネルの action-type / target-page select で矢印キーが奪われる事故防止)
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (target?.isContentEditable) return
      const area = areas.find((a) => a.id === selectedAreaId)
      if (!area) return
      const step = e.shiftKey ? 10 : 1
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onUpdateArea(area.id, { boundsX: Math.max(0, area.boundsX - step) })
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        onUpdateArea(area.id, {
          boundsX: clampX(area.boundsX + step, area.boundsWidth),
        })
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        onUpdateArea(area.id, { boundsY: Math.max(0, area.boundsY - step) })
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        onUpdateArea(area.id, {
          boundsY: clampY(area.boundsY + step, area.boundsHeight),
        })
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        onDeleteArea(area.id)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onSelectArea(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAreaId, areas, preview])

  // create 中の仮矩形
  const previewRect = useMemo(() => {
    if (drag?.mode !== 'create') return null
    const x = Math.min(drag.startX, drag.curX)
    const y = Math.min(drag.startY, drag.curY)
    const w = Math.abs(drag.curX - drag.startX)
    const h = Math.abs(drag.curY - drag.startY)
    return { x, y, w, h }
  }, [drag])

  return (
    <div className="space-y-2 select-none">
      {limitNotice && (
        <Notice tone="warn">
          {limitNotice}
        </Notice>
      )}
      {(showZoom ?? showTools) ? <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-ink-faint text-xs">ズーム</span>
        {[0.25, 0.3, 0.5, 0.75, 1].map((s) => (
          <button
            key={s}
            onClick={() => setScale(s)}
            className={`px-2 py-0.5 text-xs rounded-mini ${
              Math.abs(scale - s) < 0.01
                ? 'bg-ink text-on-accent'
                : 'bg-shell hover:bg-shell-gray text-ink-secondary'
            }`}
          >
            {Math.round(s * 100)}%
          </button>
        ))}
        <span className="ml-3 text-xs text-ink-faint">
          {dims.width}×{dims.height}
        </span>
        {!preview && (
          <span className="ml-auto text-xs text-ink-faint">
            空白でドラッグ → 新規矩形 / 矩形クリックか下の一覧で選択 / 矢印キーで微調整 / Delete で削除
          </span>
        )}
      </div> : null}
      <div
        ref={viewportRef}
        className={appearance === 'v8' ? styles.viewport : 'overflow-auto border border-hairline bg-shell'}
        style={appearance === 'v8' ? undefined : { maxHeight: '70vh' }}
      >
        <div
          ref={canvasRef}
          onMouseDown={handleCanvasMouseDown}
          className={appearance === 'v8' ? styles.canvas : 'relative bg-canvas'}
          style={{
            width: dims.width * scale,
            height: dims.height * scale,
            cursor: preview ? 'default' : 'crosshair',
          }}
        >
          {imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img width={2500} height={1686}
              src={imageUrl}
              alt=""
              className="absolute inset-0 w-full h-full pointer-events-none object-cover"
            />
          )}
          {areas.map((area, index) => {
            const overlap = isOverlapping(area, areas)
            const selected = area.id === selectedAreaId
            const borderColor = preview
              ? 'transparent'
              : overlap
                ? 'var(--color-danger)'
                : selected
                  ? 'var(--color-action)'
                  : 'var(--color-status-info)'
            return (
              <div
                key={area.id}
                onMouseDown={(e) => handleAreaMouseDown(e, area)}
                /*
                 * R233: 編集画面のエリアはキーボードだけでも選べるようにする。
                 * focus した時点で選択扱いにすると、そのまま矢印キーで動かせる。
                 * プレビューでは従来どおりクリック専用（訴求の試し押し用）。
                 */
                role={preview ? undefined : 'button'}
                tabIndex={preview ? undefined : 0}
                aria-pressed={preview ? undefined : selected}
                aria-label={
                  preview
                    ? undefined
                    : `${areaDisplayName(area, index)}、動きは${intentLabelOf(area)}`
                }
                onFocus={preview ? undefined : () => onSelectArea(area.id)}
                onKeyDown={
                  preview
                    ? undefined
                    : (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onSelectArea(area.id)
                        }
                      }
                }
                className={appearance === 'v8' ? styles.area : 'absolute focus-visible:outline-2 focus-visible:outline-status-info'}
                style={{
                  left: area.boundsX * scale,
                  top: area.boundsY * scale,
                  width: area.boundsWidth * scale,
                  height: area.boundsHeight * scale,
                  border: appearance === 'v8'
                    ? `${selected ? 3 : 1}px solid ${overlap ? 'var(--color-danger)' : selected ? 'var(--color-accent-deep)' : !imageUrl ? 'var(--color-hairline)' : 'color-mix(in srgb, var(--color-canvas) 67%, transparent)'}`
                    : `2px solid ${borderColor}`,
                  background: preview
                    ? 'transparent'
                    : appearance === 'v8'
                      ? selected ? 'color-mix(in srgb, var(--color-canvas) 33%, transparent)' : 'transparent'
                    : selected
                      ? 'color-mix(in srgb, var(--color-action) 18%, transparent)'
                      : 'color-mix(in srgb, var(--color-status-info) 10%, transparent)',
                  cursor: preview ? 'pointer' : 'move',
                  boxSizing: 'border-box',
                }}
              >
                {/* 絵 Z0uO6・kmTab：面の真ん中に面の名前。押す場所がどの面かを画像の上で分かるようにする。 */}
                {appearance === 'v8' && !preview ? (
                  <>
                    {area.boundsHeight * scale >= 40 ? <AreaIcon intent={area.intent} /> : null}
                    <span className={styles.areaName}>{areaDisplayName(area, index)}</span>
                  </>
                ) : null}
                {!preview && selected && showTools &&
                  ['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'].map((h) => (
                    <div
                      key={h}
                      onMouseDown={(e) => handleHandleMouseDown(e, area, h)}
                      style={{
                        position: 'absolute',
                        width: 8,
                        height: 8,
                        background: 'var(--color-action)',
                        ...handleStyle(h),
                      }}
                    />
                  ))}
              </div>
            )
          })}
          {previewRect && previewRect.w > 0 && previewRect.h > 0 && (
            <div
              className="absolute pointer-events-none"
              style={{
                left: previewRect.x * scale,
                top: previewRect.y * scale,
                width: previewRect.w * scale,
                height: previewRect.h * scale,
                border: '2px dashed var(--color-action)',
                background: 'color-mix(in srgb, var(--color-action) 10%, transparent)',
              }}
            />
          )}
        </div>
      </div>
      {/*
        R233: エリア一覧（要件19-64）。マウスで画像上の矩形を掴めなくても、
        ここから Tab → Enter で選べ、選んだあとは右の設定欄・矢印キーが効く。
        各ボタンの動きもここで読み上げられる。
      */}
      {!preview && showAreaList && areas.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-ink-faint text-xs font-semibold">エリア一覧</h3>
          <ul className="border-hairline divide-hairline divide-y rounded-mini border">
            {areas.map((area, index) => {
              const selected = area.id === selectedAreaId
              const name = areaDisplayName(area, index)
              return (
                <li key={area.id} className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-current={selected ? true : undefined}
                    onClick={() => onSelectArea(area.id)}
                    className={`flex-1 px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-status-info ${
                      selected ? 'bg-accent-soft text-ink font-semibold' : 'text-ink hover:bg-canvas-sunken'
                    }`}
                  >
                    <span className="mr-2">{name}</span>
                    <span className="text-ink-faint text-xs">動き: {intentLabelOf(area)}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`${name}を削除する`}
                    onClick={() => onDeleteArea(area.id)}
                    className="text-status-danger mr-2 px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-status-info"
                  >
                    削除する
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

function handleStyle(h: string): React.CSSProperties {
  const map: Record<string, React.CSSProperties> = {
    nw: { left: -4, top: -4, cursor: 'nw-resize' },
    ne: { right: -4, top: -4, cursor: 'ne-resize' },
    sw: { left: -4, bottom: -4, cursor: 'sw-resize' },
    se: { right: -4, bottom: -4, cursor: 'se-resize' },
    n: { left: '50%', top: -4, marginLeft: -4, cursor: 'n-resize' },
    s: { left: '50%', bottom: -4, marginLeft: -4, cursor: 's-resize' },
    e: { right: -4, top: '50%', marginTop: -4, cursor: 'e-resize' },
    w: { left: -4, top: '50%', marginTop: -4, cursor: 'w-resize' },
  }
  return map[h]
}
