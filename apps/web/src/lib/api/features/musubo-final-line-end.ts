import { fetchApi } from '../transport/request'
import type { ApiResponse } from '@line-crm/shared'

export interface MusuboFinalLineEndState {
  phase: 'choose' | 'scheduled' | 'ending' | 'ended'
  lineAccountId: string | null
  lineName: string
  billingState: 'awaiting_first_line' | 'trialing' | 'active' | 'past_due' | 'ended'
  interval: 'month' | 'year'
  firstChargeDate: string | null
  nextMonthlyChargeDate: string | null
  nextAnnualRenewalDate: string | null
  defaultEndAt: string | null
  lastUsableDateJst: string | null
  scheduledEndAt: string | null
  /** 契約の終了時刻。続いている間は null。 */
  endedAt?: string | null
  /** この会社にある予約の種類。 */
  saves?: Array<'booking' | 'event' | 'restaurant'>
  /** 前に終了したLINEがあるか。 */
  endedLines?: boolean
  unpaidInvoiceYen: number
}

const path = '/api/hq/billing/musubo/last-line-end'
export const musuboFinalLineEndMethods = {
  musuboFinalLineEnd: {
    get: () => fetchApi<ApiResponse<MusuboFinalLineEndState>>(path),
    change: (action: 'schedule' | 'now' | 'cancel', stepUpToken?: string) =>
      fetchApi<ApiResponse<{ phase: MusuboFinalLineEndState['phase']; end: MusuboFinalLineEndState }>>(path, {
        method: 'POST', headers: stepUpToken ? { 'X-Step-Up-Token': stepUpToken } : undefined,
        body: JSON.stringify({ action }),
      }),
  },
}
