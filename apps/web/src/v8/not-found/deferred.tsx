'use client'

/*
 * 404 の入口はどの画面でも最初に配られるため、本体は実際に開いた時だけ読む。
 * 読み込み中・失敗・やり直しをここで受け、失敗しても外枠とメニューは使える。
 */
import { useEffect, useState, type ComponentType } from 'react'
import ListState from '@/components/shared/list-state'
import TargetMissing from '@/components/shared/target-missing'
import { reloadForChunkLoadError, shouldReloadForChunkLoadError } from '@/lib/chunk-load-error'
import { loadComponentAssets } from '@/lib/load-component-assets'

export default function DeferredNotFound() {
  const [Screen, setScreen] = useState<ComponentType | null>(null)
  const [failure, setFailure] = useState<{ error: unknown } | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    void loadComponentAssets(() => import('./not-found')).then(
      (module) => { if (active) setScreen(() => module.default) },
      (error: unknown) => { if (active) setFailure({ error }) },
    )
    return () => { active = false }
  }, [attempt])

  const retryInPlace = () => {
    setFailure(null)
    setAttempt((count) => count + 1)
  }
  const retry = () => {
    if (failure && shouldReloadForChunkLoadError(failure.error)) reloadForChunkLoadError(retryInPlace)
    else retryInPlace()
  }

  if (Screen) return <Screen />
  if (failure) {
    return (
      <TargetMissing
        kind="error"
        title="ページが見つかりません"
        description="案内を読み込めませんでした。もう一度読み込むか、メニューから別のページへ移ってください。"
        onRetry={retry}
      />
    )
  }
  return <ListState kind="loading" />
}
