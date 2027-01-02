'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { salonChartsApi } from '@/lib/api/salon-charts'
import type { SalonChartPhotoDraftItem } from './salon-chart-model'

export type SalonChartPhotoViewState =
  | { status: 'loading'; url: null }
  | { status: 'ready'; url: string }
  | { status: 'error'; url: null }

/**
 * カルテ写真を認証付き fetch（Blob）で取得し、友だち・店舗・カルテ切替およびアンマウント時に
 * すべての Object URL を漏れなく URL.revokeObjectURL で解放するフック。
 */
export function useSalonChartPhotos(options: {
  friendId: string
  accountId: string | null
  chartScopeKey: string
  photos: readonly SalonChartPhotoDraftItem[]
}) {
  const { friendId, accountId, chartScopeKey, photos } = options
  const scopeKey = `${friendId}::${accountId ?? ''}::${chartScopeKey}`

  const scopeRef = useRef({ scopeKey, generation: 0 })
  const urlMapRef = useRef<Map<string, string>>(new Map())
  const inflightRef = useRef<Map<string, AbortController>>(new Map())

  const revokeAll = useCallback(() => {
    for (const controller of inflightRef.current.values()) {
      controller.abort()
    }
    inflightRef.current.clear()
    for (const url of urlMapRef.current.values()) {
      URL.revokeObjectURL(url)
    }
    urlMapRef.current.clear()
  }, [])

  // 友だち・店舗・カルテが変わった瞬間に同期的に古い Object URL を解放し、別顧客の写真が一瞬も出ないようにする。
  if (scopeRef.current.scopeKey !== scopeKey) {
    revokeAll()
    scopeRef.current = { scopeKey, generation: scopeRef.current.generation + 1 }
  }
  const currentGeneration = scopeRef.current.generation

  const [renderedGeneration, setRenderedGeneration] = useState(currentGeneration)
  const [states, setStates] = useState<Record<string, SalonChartPhotoViewState>>({})
  const [retrySeqByPhotoId, setRetrySeqByPhotoId] = useState<Record<string, number>>({})

  if (renderedGeneration !== currentGeneration) {
    setRenderedGeneration(currentGeneration)
    setStates({})
    setRetrySeqByPhotoId({})
  }

  useEffect(() => {
    return () => {
      scopeRef.current = { scopeKey: '__unmounted__', generation: scopeRef.current.generation + 1 }
      revokeAll()
    }
  }, [revokeAll])

  const photoSignature = photos.map((p) => `${p.id}:${p.scanStatus}:${retrySeqByPhotoId[p.id] ?? 0}`).join('|')

  useEffect(() => {
    const activeCleanIds = new Set(
      photos.filter((p) => p.scanStatus === 'clean').map((p) => p.id),
    )

    // 一覧から外された写真の Object URL と進行中通信を即解放する。
    for (const [id, controller] of inflightRef.current.entries()) {
      if (!activeCleanIds.has(id)) {
        controller.abort()
        inflightRef.current.delete(id)
      }
    }
    let removedAny = false
    for (const [id, url] of urlMapRef.current.entries()) {
      if (!activeCleanIds.has(id)) {
        URL.revokeObjectURL(url)
        urlMapRef.current.delete(id)
        removedAny = true
      }
    }
    if (removedAny) {
      setStates((prev) => {
        const next: Record<string, SalonChartPhotoViewState> = {}
        for (const [id, value] of Object.entries(prev)) {
          if (activeCleanIds.has(id)) next[id] = value
        }
        return next
      })
    }

    for (const photo of photos) {
      if (photo.scanStatus !== 'clean') continue
      if (urlMapRef.current.has(photo.id) || inflightRef.current.has(photo.id)) continue

      const controller = new AbortController()
      inflightRef.current.set(photo.id, controller)
      const generationAtStart = scopeRef.current.generation
      const requestedAccountId = accountId

      setStates((prev) => ({
        ...prev,
        [photo.id]: { status: 'loading', url: null },
      }))

      void salonChartsApi
        .fetchPhotoBlob(photo.id, { accountId: requestedAccountId, signal: controller.signal })
        .then((blob) => {
          if (
            controller.signal.aborted
            || scopeRef.current.generation !== generationAtStart
            || inflightRef.current.get(photo.id) !== controller
          ) {
            return
          }
          inflightRef.current.delete(photo.id)
          const objectUrl = URL.createObjectURL(blob)
          if (scopeRef.current.generation !== generationAtStart) {
            URL.revokeObjectURL(objectUrl)
            return
          }
          const prevUrl = urlMapRef.current.get(photo.id)
          if (prevUrl) URL.revokeObjectURL(prevUrl)
          urlMapRef.current.set(photo.id, objectUrl)
          setStates((prev) => ({
            ...prev,
            [photo.id]: { status: 'ready', url: objectUrl },
          }))
        })
        .catch(() => {
          if (
            controller.signal.aborted
            || scopeRef.current.generation !== generationAtStart
            || inflightRef.current.get(photo.id) !== controller
          ) {
            return
          }
          inflightRef.current.delete(photo.id)
          setStates((prev) => ({
            ...prev,
            [photo.id]: { status: 'error', url: null },
          }))
        })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoSignature, accountId, currentGeneration])

  const retryPhoto = useCallback((photoId: string) => {
    const existingController = inflightRef.current.get(photoId)
    if (existingController) {
      existingController.abort()
      inflightRef.current.delete(photoId)
    }
    const existingUrl = urlMapRef.current.get(photoId)
    if (existingUrl) {
      URL.revokeObjectURL(existingUrl)
      urlMapRef.current.delete(photoId)
    }
    setStates((prev) => ({
      ...prev,
      [photoId]: { status: 'loading', url: null },
    }))
    setRetrySeqByPhotoId((prev) => ({
      ...prev,
      [photoId]: (prev[photoId] ?? 0) + 1,
    }))
  }, [])

  const stateOf = useCallback(
    (photoId: string): SalonChartPhotoViewState => {
      if (renderedGeneration !== currentGeneration) {
        return { status: 'loading', url: null }
      }
      return states[photoId] ?? { status: 'loading', url: null }
    },
    [renderedGeneration, currentGeneration, states],
  )

  return { stateOf, retryPhoto }
}
