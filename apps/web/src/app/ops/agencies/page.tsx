'use client'

import { Suspense } from 'react'
import ListState from '@/components/shared/list-state'
import Screen from '@/v8/ops/agencies'

export default function OpsAgenciesPage() {
  return <Suspense fallback={<ListState kind="loading" title="代理店を読み込んでいます" />}><Screen /></Suspense>
}
