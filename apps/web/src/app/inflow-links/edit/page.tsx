'use client'

import { Suspense, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import PagePending from '@/components/templates/page-pending'
import { routePendingForPath } from '@/lib/route-pending'

const pending = <PagePending stage="route" {...routePendingForPath('/inflow-links/edit')} />

/** 編集は詳細で行う。前に保存したリンクから来た人を、同じ経路の詳細へ移す。 */
function ToDetail() {
  const router = useRouter()
  const id = useSearchParams().get('id')
  useEffect(() => { router.replace(id ? `/inflow-links/detail?id=${encodeURIComponent(id)}` : '/inflow-links') }, [router, id])
  return pending
}

export default function Page() { return <Suspense fallback={pending}><ToDetail /></Suspense> }
