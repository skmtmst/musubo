'use client'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import TemplateAssetEditor from '@/v8/template-edit/asset'

/* ★V8 クーポンを作る・編集する（Pen クーポン独立_v01 1A-3・1A-4）。?id= があれば編集。 */
function CouponEdit() {
  const params = useSearchParams()
  const id = params.get('id')
  return <TemplateAssetEditor key={`coupon:${id ?? 'new'}`} id={id} kind="coupon" visual={params.get('visual') === '1'} />
}
export default function CouponEditPage() {
  return <Suspense fallback={<ListState kind="loading" title="クーポンを準備しています" />}><CouponEdit /></Suspense>
}
