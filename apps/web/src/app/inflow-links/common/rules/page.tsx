'use client'

import { Suspense, useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import FriendAddListV8 from '@/v8/friend-add/list'
import FriendAddEditorV8 from '@/v8/friend-add/editor'

function FriendAddSettingsInner({ inFlightTargets }: { inFlightTargets: Set<string> }) {
  const params = useSearchParams()
  const view = params.get('view')
  if (view === 'new') return <FriendAddEditorV8 preset={{ routeId: params.get('route'), kind: params.get('kind') === 'returning' ? 'returning' : 'first_time' }} inFlightTargets={inFlightTargets} />
  if (view === 'edit') return <FriendAddEditorV8 ruleId={params.get('id') ?? undefined} inFlightTargets={inFlightTargets} />
  return <FriendAddListV8 />
}

export default function FriendAddSettingsPage() {
  const inFlightTargetsRef = useRef(new Set<string>())
  return <Suspense fallback={<ListState kind="loading" />}><FriendAddSettingsInner inFlightTargets={inFlightTargetsRef.current} /></Suspense>
}
