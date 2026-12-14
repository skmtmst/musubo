'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { useAccount } from '@/contexts/account-context'
import CampaignEdit from '@/v8/nen-campaigns/edit'
import ColumnIntros from '@/v8/nen-campaigns/column-intros'
import ListState from '@/components/shared/list-state'

function NenEditRoute() {
  const search = useSearchParams()
  const campaignKey = search.get('key') ?? ''
  const columnId = search.get('campaignKey') ?? ''
  const { selectedAccountId } = useAccount()
  return campaignKey ? <CampaignEdit campaignKey={campaignKey} /> : <ColumnIntros key={JSON.stringify([selectedAccountId, columnId])} columnId={columnId} />
}

export default function NenColumnEditPage() {
  return <Suspense fallback={<ListState kind="loading" />}><NenEditRoute /></Suspense>
}
