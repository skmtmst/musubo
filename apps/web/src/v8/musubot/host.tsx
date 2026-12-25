'use client'

import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { showsMusubot } from './screens'

const MusubotWidget = dynamic(() => import('./widget').then((module) => module.MusubotWidget), { ssr: false })

export type MusubotSurface = 'desktop' | 'phone'

/** 画面の表示と読み込みが済み、手が空いてから出す。 */
function useQuietMoment(): boolean {
  const [quiet, setQuiet] = useState(false)
  useEffect(() => {
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(() => setQuiet(true), { timeout: 4000 })
      return () => window.cancelIdleCallback(handle)
    }
    const timer = window.setTimeout(() => setQuiet(true), 1500)
    return () => window.clearTimeout(timer)
  }, [])
  return quiet
}

/**
 * 画面の右下の案内役「むすぼん」。外枠に1つだけ置く。画面側は置かない。
 * 会話は画面を移っても続くので、出さない画面でも外さずに隠す。
 */
export function MusubotHost({ surface, away = false }: { surface: MusubotSurface; away?: boolean }) {
  const screen = usePathname() ?? '/'
  const quiet = useQuietMoment()
  if (!quiet) return null
  return <MusubotWidget surface={surface} screen={screen} away={away || !showsMusubot(screen)} />
}
