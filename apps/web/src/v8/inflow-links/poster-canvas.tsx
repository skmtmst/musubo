'use client'

import { useEffect, useRef } from 'react'
import { drawPoster, loadPosterFonts, type Poster } from './poster-draw'

/** ポスターの見本。保存する物と同じ描き方で、小さく描く。 */
export default function PosterCanvas({ poster, width, label }: { poster: Poster; width: number; label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    let cancelled = false
    const pageFont = getComputedStyle(canvas).fontFamily
    void loadPosterFonts(poster, pageFont).then(() => { if (!cancelled) drawPoster(canvas, poster, width, pageFont) }).catch(() => {})
    return () => { cancelled = true }
  }, [poster, width])
  return <canvas ref={ref} width={width} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />
}
