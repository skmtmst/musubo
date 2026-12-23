'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ImageCropError, loadSourceImage, renderCroppedImage } from './image-crop-encode'
import { clampCropRect, cropStretchProblem, CROP_SOURCE_MAX_BYTES, initialCropRect, sourceImageProblem, type CropRect, type CropSize } from './image-crop-model'

/** 範囲を選んでいる（または選んだ）元の画像。［範囲を調整する］で同じ画像から選び直せるよう手元に残す。 */
export type CropSource = { index: number; file: File; url: string; size: CropSize; rect: CropRect }

type Options = {
  dims: { width: number; height: number }
  /** 決まった画像を枠へ入れる。下書きが無いときは手元に置き、下書きがあればページへ送る。 */
  onCommit: (index: number, file: File) => void | Promise<void>
  /** 受け付けられない・作れなかった理由を出す。 */
  onError: (text: string) => void
  /** ［選び直す］：別の画像を選ぶ口を開く。 */
  onRepick: (index: number) => void
}

const ACCEPTED_TYPES = ['image/png', 'image/jpeg']

/**
 * 画像を入れてから決まるまで（入れる→真ん中の範囲で自動で決める→リッチメニュー用の画像にする→決まった）の状態。
 * 範囲を変えたい人だけ［範囲を調整する］で範囲を選ぶ形（open）を開く。画像を作っている間は working。
 * 真ん中の範囲でも引き伸ばしすぎる画像は自動で決めず、理由をつけて範囲を選ぶ形を開く（stretchProblem）。
 * 新しく入れた・枠から除いた・形を変えた時は token を進め、前に始めた画像づくりが後から枠を上書きしないようにする。
 */
export function useImageCrop({ dims, onCommit, onError, onRepick }: Options) {
  const ratio = dims.width / dims.height
  const [open, setOpen] = useState<CropSource | null>(null)
  const [working, setWorking] = useState(false)
  const [sources, setSources] = useState<Record<number, CropSource>>({})
  const [softened, setSoftened] = useState<Record<number, boolean>>({})
  const urls = useRef(new Set<string>())
  const token = useRef(0)
  /** 動いている画像づくりの数。0 になった時だけ押せる形に戻す。 */
  const running = useRef(0)

  useEffect(() => () => { for (const url of urls.current) URL.revokeObjectURL(url) }, [])

  /** 範囲を決めた元の画像を、リッチメニューの大きさに描き直して枠へ入れる。mine が古くなったら入れない。 */
  const commit = useCallback(async (source: CropSource, mine: number) => {
    running.current += 1
    setWorking(true)
    try {
      const img = await loadSourceImage(source.url)
      const result = await renderCroppedImage(img, source.rect, dims, { name: source.file.name, type: source.file.type })
      if (mine !== token.current) return
      await onCommit(source.index, result.file)
      setSources((prev) => {
        const before = prev[source.index]
        if (before && before.url !== source.url) { URL.revokeObjectURL(before.url); urls.current.delete(before.url) }
        return { ...prev, [source.index]: source }
      })
      setSoftened((prev) => ({ ...prev, [source.index]: result.softened }))
      setOpen(null)
    } catch (e) {
      if (mine === token.current) onError(e instanceof ImageCropError ? e.reason : 'リッチメニュー用の画像にできませんでした。もう一度お試しください。')
    } finally {
      // 古い画像づくりが先に終わっても、まだ動いている画像づくりがあれば押せない形のままにする。
      running.current -= 1
      if (running.current === 0) setWorking(false)
    }
  }, [dims, onCommit, onError])

  /** 真ん中の範囲で決められれば決め、引き伸ばしすぎるなら範囲を選ぶ形を開いて理由を見せる。 */
  const autoCommit = useCallback(async (source: Omit<CropSource, 'rect'>, mine: number) => {
    const rect = initialCropRect(source.size, ratio)
    if (cropStretchProblem(rect, dims)) { setOpen({ ...source, rect }); return false }
    await commit({ ...source, rect }, mine)
    return true
  }, [commit, dims, ratio])

  // 大きい形⇔小さい形を変えると縦横の比が変わる。決まった画像はタブの全部を、元の画像の真ん中の範囲で順に決め直す。
  const lastRatio = useRef(ratio)
  useEffect(() => {
    if (lastRatio.current === ratio) return
    lastRatio.current = ratio
    const all = Object.values(sources).sort((a, b) => a.index - b.index)
    if (all.length === 0) return
    const mine = ++token.current
    setOpen(null)
    void (async () => {
      // 引き伸ばしすぎるタブがあっても、残りのタブは最後まで決め直す。理由は最初のそのタブで開く。
      let firstProblem: CropSource | null = null
      for (const source of all) {
        if (mine !== token.current) return
        const rect = initialCropRect(source.size, ratio)
        if (cropStretchProblem(rect, dims)) { firstProblem ??= { ...source, rect }; continue }
        await commit({ ...source, rect }, mine)
      }
      if (firstProblem && mine === token.current) setOpen(firstProblem)
    })()
  }, [commit, dims, ratio, sources])

  /** 入れた画像を読み、受け付けられれば真ん中の範囲で自動で決める。 */
  const start = useCallback(async (index: number, file: File) => {
    if (file.type && !ACCEPTED_TYPES.includes(file.type)) { onError('入れられない形式です。PNG か JPEG の画像にしてください。'); return }
    if (file.size > CROP_SOURCE_MAX_BYTES) { onError('20MB をこえる画像は入れられません。書き出すときの大きさか画質を下げてから入れてください。'); return }
    const mine = ++token.current
    const url = URL.createObjectURL(file)
    urls.current.add(url)
    try {
      const img = await loadSourceImage(url)
      if (mine !== token.current) return
      const size = { w: img.naturalWidth, h: img.naturalHeight }
      const problem = sourceImageProblem(size)
      if (problem) { onError(problem); return }
      setOpen(null)
      await autoCommit({ index, file, url, size }, mine)
    } catch (e) {
      if (mine === token.current) onError(e instanceof ImageCropError ? e.reason : '画像を読み込めませんでした。もう一度お試しください。')
    }
  }, [autoCommit, onError])

  /** 枠を動かした・大きさを変えた。 */
  const setRect = useCallback((rect: CropRect) => {
    setOpen((current) => (current ? { ...current, rect: clampCropRect(rect, current.size, ratio) } : current))
  }, [ratio])

  /** ［この範囲で使う］（［範囲を調整する］で開いた時）：選んだ範囲で描き直して、枠へ入れる。 */
  const use = useCallback(async () => {
    if (!open || working) return
    const rect = clampCropRect(open.rect, open.size, ratio)
    if (cropStretchProblem(rect, dims)) return
    await commit({ ...open, rect }, ++token.current)
  }, [commit, dims, open, ratio, working])

  /** ［選び直す］：範囲を選ぶのをやめて、別の画像を選ぶ口を開く。 */
  const repick = useCallback((index: number) => {
    token.current += 1
    setOpen((current) => {
      if (current && current.url !== sources[current.index]?.url) { URL.revokeObjectURL(current.url); urls.current.delete(current.url) }
      return null
    })
    onRepick(index)
  }, [onRepick, sources])

  /** ［範囲を調整する］：決まった画像の元の画像から、もう一度範囲を選ぶ。入れ直しは要らない。 */
  const adjust = useCallback((index: number) => {
    const source = sources[index]
    if (!source) return
    setOpen({ ...source, rect: clampCropRect(source.rect, source.size, ratio) })
  }, [ratio, sources])

  /** 枠の画像を外すときは、その枠の元の画像も手放す。 */
  const forget = useCallback((index: number) => {
    token.current += 1
    setSources((prev) => {
      const before = prev[index]
      if (!before) return prev
      URL.revokeObjectURL(before.url)
      urls.current.delete(before.url)
      const next = { ...prev }
      delete next[index]
      return next
    })
    setSoftened((prev) => ({ ...prev, [index]: false }))
  }, [])

  const dismissSoftened = useCallback((index: number) => setSoftened((prev) => ({ ...prev, [index]: false })), [])

  /** 開いている範囲を使えない理由（引き伸ばしすぎ）。使えるときは null。 */
  const stretchProblem = open ? cropStretchProblem(clampCropRect(open.rect, open.size, ratio), dims) : null

  return { open, working, ratio, stretchProblem, start, setRect, use, repick, adjust, forget, canAdjust: (index: number) => Boolean(sources[index]), softened: (index: number) => Boolean(softened[index]), dismissSoftened }
}

export type ImageCrop = ReturnType<typeof useImageCrop>
