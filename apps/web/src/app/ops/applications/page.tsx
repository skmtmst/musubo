'use client'

import { Suspense } from 'react'
import ListState from '@/components/shared/list-state'
import Screen from '@/v8/ops/applications'

export default function OpsApplicationsPage() {
  return <Suspense fallback={<ListState kind="loading" title="申込を読み込んでいます" />}><Screen /></Suspense>
}
