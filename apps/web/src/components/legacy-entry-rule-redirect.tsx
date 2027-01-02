'use client'

import { Suspense, useEffect } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import PagePending from '@/components/templates/page-pending'
import { entryRulePathFor } from '@/lib/entry-rule-paths'
import { routePendingForPath } from '@/lib/route-pending'

const pending = <PagePending stage="route" {...routePendingForPath('/friend-add-settings')} />

function ToCurrentPath() {
  const router = useRouter()
  const pathname = usePathname() ?? ''
  const search = useSearchParams()?.toString() ?? ''
  useEffect(() => {
    const next = entryRulePathFor(pathname, search)
    if (next) router.replace(next)
  }, [router, pathname, search])
  return pending
}

/** ブックマーク・お知らせ・ほかの画面に残る前のURLを、同じ中身の今の画面へ移す。 */
export default function LegacyEntryRuleRedirect() {
  return <Suspense fallback={pending}><ToCurrentPath /></Suspense>
}
