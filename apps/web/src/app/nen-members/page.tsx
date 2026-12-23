'use client'

import { useRef } from 'react'
import { useAccount } from '@/contexts/account-context'
import PhotoReviewV8, { createPhotoReviewInFlightLocks } from '@/v8/nen-posts/review'

export default function PhotoReviewsPage() {
  const { selectedAccountId } = useAccount()
  const locksRef = useRef<ReturnType<typeof createPhotoReviewInFlightLocks> | null>(null)
  if (!locksRef.current) locksRef.current = createPhotoReviewInFlightLocks()
  return <PhotoReviewV8 key={selectedAccountId ?? 'no-account'} accountId={selectedAccountId} inFlightLocks={locksRef.current} />
}
