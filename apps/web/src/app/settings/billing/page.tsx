'use client'

import { BillingScreen } from '@/v8/hq/billing'

/** 店の設定 › 請求。契約は会社で1つなので、中身は統括の請求と同じ。 */
export default function Page() {
  return <BillingScreen place="store" />
}
