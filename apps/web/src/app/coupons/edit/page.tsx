'use client'
import { Suspense, useEffect, useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import TemplateAssetEditor from '@/v8/template-edit/asset'
import { createCouponLiveGeneration, type CouponLiveGeneration } from '@/v8/template-edit/stored-asset-editor'

/* ★V8 クーポンを作る・編集する（Pen クーポン独立_v01 1A-3・1A-4）。?id= があれば編集。 */
function CouponEdit({ pendingWrites, liveGeneration }: { pendingWrites: Set<string>; liveGeneration: CouponLiveGeneration }) {
  const params = useSearchParams()
  const id = params.get('id')
  const initialFolder = id ? null : params.get('folder')
  const initialFolderName = id ? null : params.get('folderName')
  const routeId = id ?? null
  if (liveGeneration.initialized && liveGeneration.id !== routeId) {
    liveGeneration.id = routeId
    liveGeneration.epoch += 1
  }
  return <TemplateAssetEditor key={`coupon:${id ?? 'new'}`} id={id} kind="coupon" visual={params.get('visual') === '1'} initialFolder={initialFolder} initialFolderName={initialFolderName} pendingWrites={pendingWrites} liveGeneration={liveGeneration} />
}
export default function CouponEditPage() {
  const pendingWrites = useRef(new Set<string>())
  const liveGeneration = useRef<CouponLiveGeneration>(createCouponLiveGeneration())
  useEffect(() => {
    liveGeneration.current.active = true
    return () => {
      liveGeneration.current.active = false
      liveGeneration.current.epoch += 1
    }
  }, [])
  return <Suspense fallback={<ListState kind="loading" title="クーポンを準備しています" />}><CouponEdit pendingWrites={pendingWrites.current} liveGeneration={liveGeneration.current} /></Suspense>
}
