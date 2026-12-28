'use client'

import { useCallback, useEffect, useState, type Attributes, type ComponentType } from 'react'
import { createClientLogger } from '@line-crm/shared'
import Dialog, { type DialogProps } from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import TargetMissing from '@/components/shared/target-missing'
import { reloadForChunkLoadError, shouldReloadForChunkLoadError } from '@/lib/chunk-load-error'
import { loadComponentAssets } from '@/lib/load-component-assets'

const clientLogger = createClientLogger('admin')

export type GuideWindowFrameProps = Pick<
  DialogProps,
  | 'size'
  | 'designLayout'
  | 'designWidth'
  | 'exactDesignWidth'
  | 'designMinHeight'
  | 'headerIcon'
  | 'headerDivider'
  | 'footerDivider'
  | 'showCloseButton'
  | 'plainCloseButton'
  | 'busy'
> & {
  onCancel: () => void
}

function GuideWindowFallback({
  failed,
  frame,
  onRetry,
}: {
  failed: boolean
  frame: GuideWindowFrameProps
  onRetry: () => void
}) {
  return (
    <Dialog
      open
      {...frame}
      showCloseButton={failed ? true : frame.showCloseButton}
      plainCloseButton={failed ? (frame.plainCloseButton ?? true) : frame.plainCloseButton}
      title={failed ? '案内を読み込めませんでした' : '案内を読み込んでいます'}
    >
      {failed ? (
        <TargetMissing
          kind="error"
          title="案内を読み込めませんでした"
          description="通信状況を確認して、もう一度読み込んでください。"
          onRetry={onRetry}
        />
      ) : (
        <ListState kind="loading" />
      )}
    </Dialog>
  )
}

/** 案内窓が開かれる時まで部品の取得を遅らせ、読込中もモーダル枠と背面保護を維持する。 */
export function deferredGuideWindow<P extends object>(
  loader: () => Promise<ComponentType<P>>,
  getFrame: (props: P) => GuideWindowFrameProps,
): ComponentType<P> {
  let cached: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null
  const load = () =>
    (pending ??= loadComponentAssets(loader)
      .then((loaded) => {
        cached = loaded
        return loaded
      })
      .catch((error) => {
        pending = null
        throw error
      }))

  return function DeferredGuideWindow(props: P) {
    const [Component, setComponent] = useState<ComponentType<P> | null>(() => cached)
    const [failure, setFailure] = useState<{ error: unknown } | null>(null)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
      if (cached) {
        setFailure(null)
        setComponent(() => cached)
        return
      }
      let active = true
      setFailure(null)
      void load().then(
        (loaded) => {
          if (!active) return
          setFailure(null)
          setComponent(() => loaded)
        },
        (error: unknown) => {
          clientLogger.error('guide_window_load_failed')
          if (active) setFailure({ error })
        },
      )
      return () => {
        active = false
      }
    }, [attempt])

    const retryInPlace = useCallback(() => {
      setFailure(null)
      setAttempt((count) => count + 1)
    }, [])

    const retry = useCallback(() => {
      if (failure && shouldReloadForChunkLoadError(failure.error)) {
        reloadForChunkLoadError(retryInPlace)
        return
      }
      retryInPlace()
    }, [failure, retryInPlace])

    if (Component) {
      return <Component {...(props as P & Attributes)} />
    }
    return <GuideWindowFallback failed={failure !== null} frame={getFrame(props)} onRetry={retry} />
  }
}
