'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { notifyToast } from '@/components/shared/toast'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { fetchApi } from '@/lib/api'
import { formatAt } from '@/v8/restaurant/inventory/public/format/index'
import { isMediaConnectCode, MailForwardDialog, MediaConnectDialog, type IntakeAddressState } from '@/v8/restaurant/inventory/public/channels/index'
import type { BookingSite } from './use-booking-sites'

/** 予約サイトの［連携］の先。設定の画面を離れずに、つなぎ終わりまで案内する。 */
export default function BookingSiteConnect({ accountId, storeId, site, onRefresh, onClose }: {
  accountId: string
  storeId: string
  site: BookingSite
  onRefresh: () => void
  onClose: () => void
}) {
  const [intake, setIntake] = useState<IntakeAddressState>({ status: 'loading' })
  const [issuing, setIssuing] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const loadAddress = useCallback(() => {
    setIntake({ status: 'loading' })
    void restaurantTestApi.listIntakeAddresses(accountId, storeId)
      .then((res) => { if (mounted.current) setIntake(res.data[0] ? { status: 'ready', address: res.data[0].address } : { status: 'none' }) })
      .catch(() => { if (mounted.current) setIntake({ status: 'error' }) })
  }, [accountId, storeId])
  useEffect(loadAddress, [loadAddress])

  const issue = () => {
    if (issuing) return
    setIssuing(true)
    void restaurantTestApi.issueIntakeAddress(accountId, storeId)
      .then((res) => { if (mounted.current) setIntake({ status: 'ready', address: res.data.address }) })
      .catch((error: unknown) => notifyToast(describeApiFailure(error, '取り込みアドレスの発行')))
      .finally(() => { if (mounted.current) setIssuing(false) })
  }
  const start = (verificationId: string) => {
    void fetchApi(`/api/restaurant-test/media-verifications/${encodeURIComponent(verificationId)}/start?account_id=${encodeURIComponent(accountId)}`, { method: 'POST', body: JSON.stringify({ storeId }) })
      .catch(() => undefined).finally(onRefresh)
  }
  const shared = {
    open: true, intake, issuing, connected: site.connected, verification: site.verification,
    lastReceived: site.lastReceivedAt ? formatAt(site.lastReceivedAt) : null,
    onIssue: issue, onRetry: loadAddress, onRefresh, onStart: start, onClose,
  }
  if (!isMediaConnectCode(site.code)) {
    return <MailForwardDialog {...shared} storeCode={site.storeCode} onSaveStoreCode={(storeCode) => restaurantTestApi.saveMediaStoreCode(accountId, 'ikyu', { storeId, storeCode }).then(onRefresh)} />
  }
  return (
    <MediaConnectDialog
      {...shared}
      code={site.code}
      adminUrl={site.loginUrl}
      connectedActions={<Button href="/settings/booking-media">解除・くわしい設定</Button>}
    />
  )
}
