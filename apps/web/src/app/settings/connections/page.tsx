'use client'

import { Suspense } from 'react'
import ConnectionsScreen from '@/v8/settings/connections/screen'

/* useSearchParams は静的書き出しのため Suspense の中でだけ使える。 */
export default function Page() {
  return <Suspense fallback={null}><ConnectionsScreen /></Suspense>
}
