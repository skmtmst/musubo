'use client'

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { X } from 'lucide-react'
import Button from '@/components/shared/button'
import FilterChip from '@/components/shared/filter-chip'
import styles from './post-image-crop.module.css'
import { ApiError } from '@/lib/api'
import { describeApiFailure, japaneseDetailOf } from '@/components/shared/api-error-message'
import {
  CROP_SCALE_MIN, CROP_SHAPE_LABELS, FULL_FRAME, clampFrame, containSize, defaultShape, frameRect,
  outputSize, padRect, scaleFromCorner, shapeAllowed, shapeRatio, shapesFor, type CropFit, type CropFrame, type CropShape,
} from './post-image-crop-geometry'

/** square はクーポンの画像（Pen クーポン独立_v01 1B-5）。一覧・詳細・トークのカードで同じ正方形を使う。 */
export type CropTarget = 'google' | 'instagram' | 'square'
export type CropSource = { file?: File; url?: string; name: string; mediaId?: string }

function outputName(name: string, target: CropTarget) {
  const stem = name.replace(/\.[^.]+$/, '')
  return `${stem}${target === 'instagram' ? '-instagram' : target === 'square' ? '-square' : ''}.jpg`
}

/**
 * 画像の切り取りの窓。画像は動かさず全体を見せ、切り取りの枠を動かす・大きさを変える。
 * 投稿用（google・instagram）は切り取る形を選べる。square（クーポン）は正方形だけ。
 */
export function PostImageCrop({ target, source, step, lockedRatio, onClose, onConfirm }: {
  target: CropTarget
  /** Google → Instagram と続けて決めるときの順番（例：1 / 2）。 */
  step?: { current: number; total: number }
  /** 2枚目からの Instagram の画像。1枚目と同じ形にそろえる（Instagram が1枚目の形で全部を切るため）。 */
  lockedRatio?: number
  source: CropSource
  onClose: () => void
  onConfirm: (file: File) => Promise<void>
}) {
  const stage = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const drag = useRef<{ mode: 'move' | 'resize'; x: number; y: number; frame: CropFrame } | null>(null)
  const [src, setSrc] = useState('')
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  const [shape, setShape] = useState<CropShape>(target === 'square' ? 'square' : target === 'google' ? 'landscape' : 'original')
  const [fit, setFit] = useState<CropFit>('cut')
  const [frame, setFrame] = useState<CropFrame>(FULL_FRAME)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  const busyRef = useRef(false)
  const sourceRef = useRef(source)
  if (sourceRef.current !== source) {
    sourceRef.current = source
    busyRef.current = false
  }
  const fixedSquare = target === 'square'
  const instagram = target === 'instagram'
  const title = target === 'google' ? 'Google に出す画像' : fixedSquare ? '画像を正方形に切り取る' : 'Instagram に出す画像'
  const imageRatio = dimensions.width && dimensions.height ? dimensions.width / dimensions.height : 0
  const google = target === 'google'
  const ratio = lockedRatio ?? (imageRatio ? shapeRatio(shape, imageRatio) : 1)
  const padded = fit === 'pad' && !fixedSquare
  const shown = containSize(imageRatio, stageSize)
  const rect = imageRatio ? frameRect(frame, ratio, imageRatio) : null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      busyRef.current = false
    }
  }, [])

  useEffect(() => {
    const next = source.file ? URL.createObjectURL(source.file) : source.url ?? ''
    setSrc(next)
    setDimensions({ width: 0, height: 0 })
    setShape(target === 'square' ? 'square' : target === 'google' ? 'landscape' : 'original')
    setFit('cut')
    setFrame(FULL_FRAME)
    setError('')
    setBusy(false)
    return () => { if (source.file) URL.revokeObjectURL(next) }
  }, [source, target])

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const priorOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButton.current?.focus()
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose() }
    document.addEventListener('keydown', keydown)
    return () => { document.removeEventListener('keydown', keydown); document.body.style.overflow = priorOverflow; previous?.focus() }
  }, [busy, onClose])

  useEffect(() => {
    if (!stage.current) return
    const observer = new ResizeObserver(() => {
      const bounds = stage.current?.getBoundingClientRect()
      if (bounds) setStageSize({ width: bounds.width, height: bounds.height })
    })
    observer.observe(stage.current)
    return () => observer.disconnect()
  }, [])

  /** 画像を読めたら、その画像で選べる形のうち「元のまま」に近いものから始める。枠は画像いっぱい。 */
  const imageLoaded = (width: number, height: number) => {
    setDimensions({ width, height })
    if (!fixedSquare && !google && width && height) setShape(defaultShape(width / height, instagram))
    setFrame(FULL_FRAME)
  }

  const chooseShape = (next: CropShape) => {
    if (!imageRatio || !shapeAllowed(next, imageRatio, instagram)) return
    setShape(next)
    setFrame(current => clampFrame({ ...current, scale: 1 }, shapeRatio(next, imageRatio), imageRatio))
  }

  const pointerDown = (mode: 'move' | 'resize') => (event: ReactPointerEvent<HTMLElement>) => {
    if (!imageRatio || busy) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { mode, x: event.clientX, y: event.clientY, frame }
  }
  const pointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const started = drag.current
    if (!started || !shown.width || !shown.height || !imageRatio) return
    if (started.mode === 'move') {
      setFrame(clampFrame({
        ...started.frame,
        cx: started.frame.cx + (event.clientX - started.x) / shown.width,
        cy: started.frame.cy + (event.clientY - started.y) / shown.height,
      }, ratio, imageRatio))
      return
    }
    const bounds = image.current?.getBoundingClientRect()
    if (!bounds?.width || !bounds.height) return
    const pointer = { x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height }
    setFrame(clampFrame({ ...started.frame, scale: scaleFromCorner(started.frame, ratio, imageRatio, pointer) }, ratio, imageRatio))
  }
  const pointerUp = () => { drag.current = null }

  /** 矢印キーで枠を動かす（マウスを使わない人の操作）。 */
  const keyMove = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!imageRatio || busy) return
    const step = event.shiftKey ? 0.1 : 0.02
    const delta = event.key === 'ArrowLeft' ? [-step, 0] : event.key === 'ArrowRight' ? [step, 0]
      : event.key === 'ArrowUp' ? [0, -step] : event.key === 'ArrowDown' ? [0, step] : null
    if (!delta) return
    event.preventDefault()
    setFrame(current => clampFrame({ ...current, cx: current.cx + delta[0], cy: current.cy + delta[1] }, ratio, imageRatio))
  }

  const applyCrop = async () => {
    const img = image.current
    if (!img || !img.naturalWidth || !rect || busy || busyRef.current) return
    const activeSource = sourceRef.current
    const isCurrent = () => mountedRef.current && sourceRef.current === activeSource
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const { width, height } = outputSize(ratio, target === 'google')
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('画像を処理できませんでした。')
      if (padded) {
        const at = padRect(imageRatio, { width, height })
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, width, height)
        context.drawImage(img, at.x, at.y, at.width, at.height)
      } else context.drawImage(img, rect.left * img.naturalWidth, rect.top * img.naturalHeight, rect.width * img.naturalWidth, rect.height * img.naturalHeight, 0, 0, width, height)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
      if (!isCurrent()) return
      if (!blob) throw new Error('画像を保存できませんでした。')
      await onConfirm(new File([blob], outputName(source.name, target), { type: 'image/jpeg' }))
    } catch (cause) {
      if (!isCurrent()) return
      setError(
        cause instanceof ApiError && (cause.status === 403 || cause.status === 429)
          ? describeApiFailure(cause, '画像の保存')
          : japaneseDetailOf(cause) || '画像を保存できませんでした。',
      )
    } finally {
      if (isCurrent()) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }

  const percent = (value: number) => `${value * 100}%`
  return <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <div className={styles.dialog} role="dialog" aria-modal="true" aria-label={title}>
      <div className={styles.header}>
        <div><h2>{step ? `${title}（${step.current} / ${step.total}）` : title}</h2><p className={styles.headerNote}>{fixedSquare ? '枠を動かして、クーポンに出す範囲を決めます。' : google ? 'Google では横長（4:3）で出ます。' : lockedRatio ? '2枚目からは、1枚目と同じ形になります。' : 'Instagram に出す形と範囲を決めます。'}</p></div>
        <button ref={closeButton} className={styles.close} type="button" aria-label="閉じる" onClick={onClose} disabled={busy}><X size={22} /></button>
      </div>
      <div className={styles.body}>
        <div className={styles.stageWrap}>
          {padded && src ? <div className={styles.padPreview} style={{ aspectRatio: String(ratio) }} data-crop-pad=""><img src={src} alt="出来上がりの見え方" /></div> : null}
          <div ref={stage} className={styles.stage} data-hidden={padded || undefined}>
            <div className={styles.canvas} style={shown.width ? { width: shown.width, height: shown.height } : undefined} data-crop-canvas="">
              {src ? <img ref={image} src={src} alt="" crossOrigin={source.file ? undefined : 'anonymous'} draggable={false}
                onLoad={(event) => imageLoaded(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
                onError={() => setError('画像を読み込めませんでした。')} /> : null}
              {rect && !padded ? <div className={styles.frame} role="group" aria-label="切り取る範囲。矢印キーで動かせます" tabIndex={0} data-crop-frame=""
                style={{ left: percent(rect.left), top: percent(rect.top), width: percent(rect.width), height: percent(rect.height) }}
                onKeyDown={keyMove} onPointerDown={pointerDown('move')} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}>
                {(['nw', 'ne', 'sw', 'se'] as const).map(corner => <span key={corner} className={`${styles.handle} ${styles[corner]}`} data-crop-handle={corner}
                  onPointerDown={pointerDown('resize')} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} />)}
              </div> : null}
            </div>
          </div>
        </div>
        <div className={styles.settings}>
          <div><span>選択した画像</span><strong>{source.name}</strong></div>
          {fixedSquare ? null : <div>
            <span id="post-image-fit-label">画像の入れ方</span>
            <div className={styles.shapes} role="group" aria-labelledby="post-image-fit-label">
              <FilterChip showCheck={false} selected={fit === 'cut'} disabled={!imageRatio || busy} onChange={() => setFit('cut')}>切り取る</FilterChip>
              <FilterChip showCheck={false} selected={fit === 'pad'} disabled={!imageRatio || busy} onChange={() => setFit('pad')}>全体を入れる</FilterChip>
            </div>
          </div>}
          {fixedSquare ? <div><span>切り取る形</span><strong>正方形</strong></div> : google || lockedRatio ? <div><span>形</span><strong>{google ? '横長 4:3（Google に出る形）' : '1枚目と同じ形'}</strong></div> : <div>
            <span id="post-image-shape-label">切り取る形</span>
            <div className={styles.shapes} role="group" aria-labelledby="post-image-shape-label">
              {shapesFor(google).map(option => <FilterChip key={option} showCheck={false} selected={shape === option}
                disabled={!imageRatio || busy || !shapeAllowed(option, imageRatio, instagram)}
                title={imageRatio && !shapeAllowed(option, imageRatio, instagram) ? 'この画像の形のままでは Instagram に出せません' : undefined}
                onChange={() => chooseShape(option)}>{CROP_SHAPE_LABELS[option]}</FilterChip>)}
            </div>
          </div>}
          {padded ? null : <div><label htmlFor="post-image-frame-size">枠の大きさ</label><input id="post-image-frame-size" type="range" min={CROP_SCALE_MIN} max="1" step="0.01" value={frame.scale} disabled={!imageRatio || busy}
            onChange={(event) => { if (imageRatio) setFrame(current => clampFrame({ ...current, scale: Number(event.target.value) }, ratio, imageRatio)) }} /><div className={styles.zoomEnds}><span>小</span><span>大</span></div></div>}
          {padded ? <div><span>切らずに、足りない所を白で埋めます</span></div> : <div><span>{fixedSquare ? '暗い部分は表示されません' : '暗い部分は投稿されません'}</span></div>}
        </div>
      </div>
      <div className={styles.footer}><span>{fixedSquare ? '切り取った正方形の画像を保存します。' : '元画像は保持され、投稿用の表示範囲だけが保存されます。'}</span><div><Button onClick={onClose} disabled={busy}>キャンセル</Button><Button variant="primary" onClick={() => void applyCrop()} disabled={!dimensions.width || busy} busy={busy}>{step && step.current < step.total ? '次へ（Instagram の画像）' : fixedSquare ? 'この位置で確定' : 'この画像で決める'}</Button></div></div>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
    </div>
  </div>
}
