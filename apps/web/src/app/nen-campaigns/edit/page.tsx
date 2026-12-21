'use client'

import { Suspense, useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import { useAccount } from '@/contexts/account-context'
import CampaignEdit from '@/v8/nen-campaigns/edit'
import ColumnIntros from '@/v8/nen-campaigns/column-intros'
import ListState from '@/components/shared/list-state'

function NenEditRoute({ saveLocks }: { saveLocks: Set<string> }) {
  const search = useSearchParams()
  const campaignKey = search.get('key') ?? ''
  const columnId = search.get('campaignKey') ?? ''
  const { selectedAccountId } = useAccount()
  return campaignKey ? <CampaignEdit campaignKey={campaignKey} /> : <ColumnIntros key={JSON.stringify([selectedAccountId, columnId])} columnId={columnId} saveLocks={saveLocks} />
}

export default function NenColumnEditPage() {
  const saveLocksRef = useRef(new Set<string>())
  return <Suspense fallback={<ListState kind="loading" />}><NenEditRoute saveLocks={saveLocksRef.current} /></Suspense>
}
