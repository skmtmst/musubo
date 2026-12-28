'use client'

import PagePending from '@/components/templates/page-pending'
import { routePendingForPath } from '@/lib/route-pending'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import AiConnectSettings from '@/v8/mcp-connect/settings-page'

function Settings() {
  return <AiConnectSettings chosen={useSearchParams().get('app')} />
}

// useSearchParams は Suspense の中でしか使えない（静的書き出しのため）。
export default function Page() {
  return <Suspense fallback={<PagePending stage="route" {...routePendingForPath("/settings/ai-connect")} />}><Settings /></Suspense>
}
