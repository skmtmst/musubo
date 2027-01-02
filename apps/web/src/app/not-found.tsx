'use client'

import { usePageTitle } from '@/components/shell/page-chrome'
import DeferredNotFound from '@/v8/not-found/deferred'

export default function NotFound() {
  usePageTitle('ページが見つかりません')
  return <DeferredNotFound />
}
