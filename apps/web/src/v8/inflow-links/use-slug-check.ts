'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { ROUTE_SLUG_FORMAT_MESSAGE, ROUTE_SLUG_PATTERN, ROUTE_SLUG_TAKEN_MESSAGE } from './route-form'

const WAIT_MS = 300

/**
 * 書いている末尾が使えるかを、手が止まってから確かめる。使えない時だけ理由を返す。
 * 確かめられなかった時は何も言わない（保存した時にもう一度確かめるため、使えるとは出さない）。
 */
export function useSlugCheck(routeId: string, slug: string, savedSlug: string): string {
  const [result, setResult] = useState({ slug: '', message: '' })
  const wanted = slug !== savedSlug && ROUTE_SLUG_PATTERN.test(slug)
  useEffect(() => {
    if (!wanted) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void api.entryRoutes.slugAvailability(slug, routeId).then((response) => {
        if (cancelled || !response.success || typeof response.data?.available !== 'boolean') return
        // 空いたと分かった時は、同じ末尾に残っている前の理由も消す。
        setResult({ slug, message: response.data.available ? '' : response.data.reason === 'format' ? ROUTE_SLUG_FORMAT_MESSAGE : ROUTE_SLUG_TAKEN_MESSAGE })
      }).catch(() => {})
    }, WAIT_MS)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [routeId, slug, wanted])
  return wanted && result.slug === slug ? result.message : ''
}
