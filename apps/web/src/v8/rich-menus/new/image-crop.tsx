'use client'

import Button from '@/components/shared/button'
import { FieldError } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import { Loader } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import styles from '../../../app/rich-menus/new/create-v8.module.css'
import { cropStageScale, moveCropRect, resizeCropRect, type CropCorner, type CropRect } from './image-crop-model'
import type { ImageCrop } from './use-image-crop'

const CORNERS: CropCorner[] = ['nw', 'ne', 'sw', 'se']
const CORNER_LABEL: Record<CropCorner, string> = { nw: '左上', ne: '右上', sw: '左下', se: '右下' }

type Guide = { left: number; top: number; width: number; height: number }

/**
 * 使う範囲を選ぶ（pen v02「3」「3-2」③④）。
 * 左に入れた画像と枠、右に大きさの説明と［この範囲で使う］［選び直す］。枠の比は形に合わせて固定し、
 * 枠の中に今の形のボタンの区切りを白い線で重ねる。作っている間は画像の上に処理中を重ね、ボタンは押せない。
 */
export function ImageCropPanel({ crop, dims, guides, label, disabled, error }: {
  crop: ImageCrop
  dims: { width: number; height: number }
  guides: Guide[]
  /** タブがあるとき、どのタブの画像か。 */
  label?: string
  disabled?: boolean
  error?: string | null
}) {
  const source = crop.open
  const drag = useRef<{ kind: 'move' | CropCorner; x: number; y: number; rect: CropRect } | null>(null)
  const row = useRef<HTMLDivElement | null>(null)
  const [rowWidth, setRowWidth] = useState(0)
  useEffect(() => {
    const node = row.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => setRowWidth(entries[0]?.contentRect.width ?? 0))
    observer.observe(node)
    return () => observer.disconnect()
  }, [source])
  if (!source) return null
  const scale = cropStageScale(source.size, rowWidth)
  const rect = source.rect
  const locked = disabled || crop.working

  const begin = (kind: 'move' | CropCorner) => (event: PointerEvent<HTMLElement>) => {
    if (locked) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { kind, x: event.clientX, y: event.clientY, rect }
  }
  const moveTo = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current
    if (!start) return
    const dx = (event.clientX - start.x) / scale
    const dy = (event.clientY - start.y) / scale
    crop.setRect(start.kind === 'move'
      ? moveCropRect(start.rect, dx, dy, source.size, crop.ratio)
      : resizeCropRect(start.rect, start.kind, dx, dy, source.size, crop.ratio))
  }
  const end = () => { drag.current = null }
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (locked) return
    const step = (event.shiftKey ? 50 : 10) / scale
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
    if (!delta) return
    event.preventDefault()
    crop.setRect(moveCropRect(rect, delta[0]!, delta[1]!, source.size, crop.ratio))
  }

  return (
    <div
      ref={row}
      className={error ? `${styles.cropRow} ${styles.cropRowError}` : styles.cropRow}
      data-testid="rich-menu-image-crop"
      data-invalid={error ? 'true' : undefined}
    >
      <div className={styles.cropStage} style={{ width: source.size.w * scale, height: source.size.h * scale }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- 手元の blob を枠と同じ座標で重ねるため素の img を使う */}
        <img className={styles.cropImage} src={source.url} alt={label ? `${label}に入れた画像` : '入れた画像'} draggable={false} />
        <div
          className={styles.cropFrame}
          style={{ left: rect.x * scale, top: rect.y * scale, width: rect.w * scale, height: rect.h * scale }}
          role="group"
          tabIndex={locked ? -1 : 0}
          aria-label="使う範囲の枠。矢印キーで動かせます（Shift で大きく）"
          onPointerDown={begin('move')}
          onPointerMove={moveTo}
          onPointerUp={end}
          onPointerCancel={end}
          onKeyDown={onKey}
        >
          {guides.map((guide, index) => (
            <span key={index} className={styles.cropGuide} aria-hidden="true"
              style={{ left: `${guide.left}%`, top: `${guide.top}%`, width: `${guide.width}%`, height: `${guide.height}%` }} />
          ))}
          {CORNERS.map((corner) => (
            <span key={corner} className={styles.cropHandle} data-corner={corner} aria-hidden="true"
              title={`${CORNER_LABEL[corner]}の角で大きさを変える`}
              onPointerDown={begin(corner)} onPointerMove={moveTo} onPointerUp={end} onPointerCancel={end} />
          ))}
        </div>
        {crop.working ? (
          <div className={styles.cropWorking} role="status">
            <Loader size={24} aria-hidden="true" className={styles.cropSpin} />
            <span>リッチメニュー用の画像にしています…</span>
          </div>
        ) : null}
      </div>
      <div className={styles.cropSide}>
        <p className={styles.cropSideTitle}>{label ? `${label}：使う範囲を選ぶ` : '使う範囲を選ぶ'}</p>
        <p className={styles.cropSideText}>
          {source.size.w}×{source.size.h} → {dims.width}×{dims.height}
          <br />
          この大きさで保存します
        </p>
        <p className={styles.cropSideHint}>白い線がボタンの区切りです</p>
        {crop.stretchProblem ? <Notice tone="danger" message={crop.stretchProblem} /> : null}
        <FieldError id={`rich-menu-crop-error-${source.index}`}>{error}</FieldError>
        <div className={styles.cropButtons}>
          <Button type="button" variant="primary" fullWidth disabled={locked || Boolean(crop.stretchProblem)} data-crop-confirm="true" onClick={() => void crop.use()}>この範囲で使う</Button>
          <Button type="button" fullWidth disabled={locked} data-crop-repick="true" onClick={() => crop.repick(source.index)}>{crop.stretchProblem ? '別の画像を選ぶ' : '選び直す'}</Button>
        </div>
      </div>
    </div>
  )
}
