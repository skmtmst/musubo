'use client'

import deferredComponent from '@/components/shared/deferred-component'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { QuietBoundary } from './quiet-boundary'
import { showsMusubot } from './screens'

/** 読み込めない時は、何も出さない。案内役のために、開いている画面を止めない。 */
const MusubotWidget = deferredComponent(() => import('./widget').then((module) => module.MusubotWidget, () => () => null), { cssFailure: 'reject' })

export type MusubotSurface = 'desktop' | 'phone'

/** 手が空いてから読み始め、実際の表示は共通処理がコードとCSSを読めてから行う。 */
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
  return <QuietBoundary><MusubotWidget surface={surface} screen={screen} away={away || !showsMusubot(screen)} /></QuietBoundary>
}
