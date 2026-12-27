'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Attributes, type ComponentType, type RefObject } from 'react'
import Dialog, { type DialogProps } from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import TargetMissing from '@/components/shared/target-missing'
import { createClientLogger } from '@line-crm/shared'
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
> & {
  onCancel: () => void
}

function GuideWindowFallback({
  failed,
  frame,
  handedOffRef,
  onRetry,
  openerRef,
}: {
  failed: boolean
  frame: GuideWindowFrameProps
  handedOffRef: RefObject<boolean>
  onRetry: () => void
  openerRef: RefObject<HTMLElement | null>
}) {
  useLayoutEffect(() => {
    return () => {
      if (!handedOffRef.current) return
      const opener = openerRef.current
      if (opener && opener.isConnected) opener.focus()
    }
  }, [handedOffRef, openerRef])

  return (
    <Dialog
      open
      {...frame}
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
    const [opener] = useState<HTMLElement | null>(() =>
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null,
    )
    const openerRef = useRef<HTMLElement | null>(opener)
    const handedOffRef = useRef(false)
    const [Component, setComponent] = useState<ComponentType<P> | null>(() => cached)
    const [failed, setFailed] = useState(false)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
      if (cached) {
        handedOffRef.current = true
        setFailed(false)
        setComponent(() => cached)
        return
      }
      let active = true
      setFailed(false)
      void load().then(
        (loaded) => {
          if (!active) return
          handedOffRef.current = true
          setFailed(false)
          setComponent(() => loaded)
        },
        () => {
          clientLogger.error('guide_window_load_failed')
          if (active) setFailed(true)
        },
      )
      return () => {
        active = false
      }
    }, [attempt])

    const retry = useCallback(() => {
      setFailed(false)
      setAttempt((count) => count + 1)
    }, [])

    if (Component) {
      handedOffRef.current = true
      return <Component {...(props as P & Attributes)} />
    }
    return (
      <GuideWindowFallback
        failed={failed}
        frame={getFrame(props)}
        handedOffRef={handedOffRef}
        onRetry={retry}
        openerRef={openerRef}
      />
    )
  }
}
