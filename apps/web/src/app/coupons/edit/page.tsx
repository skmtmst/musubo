'use client'
import { Suspense, useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import TemplateAssetEditor from '@/v8/template-edit/asset'

/* ★V8 クーポンを作る・編集する（Pen クーポン独立_v01 1A-3・1A-4）。?id= があれば編集。 */
function CouponEdit({ pendingWrites }: { pendingWrites: Set<string> }) {
  const params = useSearchParams()
  const id = params.get('id')
  return <TemplateAssetEditor key={`coupon:${id ?? 'new'}`} id={id} kind="coupon" visual={params.get('visual') === '1'} pendingWrites={pendingWrites} />
}
export default function CouponEditPage() {
  const pendingWrites = useRef(new Set<string>())
  return <Suspense fallback={<ListState kind="loading" title="クーポンを準備しています" />}><CouponEdit pendingWrites={pendingWrites.current} /></Suspense>
}
