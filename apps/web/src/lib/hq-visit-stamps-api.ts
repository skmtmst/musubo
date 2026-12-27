import type { VisitStampGroupCandidate, VisitStampGroupCard, VisitStampGroupCardInput, VisitStampGroupStat, VisitStampGroupSummary } from '@line-crm/shared'
import { fetchApi } from './api'
import { VISIT_STAMP_CONTRACT } from './visit-stamps-api'

type Response<T> = { success: true; data: T }
const card = (id: string) => `/api/hq/visit-stamps/cards/${encodeURIComponent(id)}`

/** 統括の共通の来店スタンプ。月は YYYY-MM（日本時間）。 */
export const hqVisitStampsApi = {
  list: (month: string) => fetchApi<Response<VisitStampGroupSummary[]>>(`/api/hq/visit-stamps/cards?${new URLSearchParams({ month })}`),
  stores: () => fetchApi<Response<VisitStampGroupCandidate[]>>('/api/hq/visit-stamps/stores'),
  read: (id: string) => fetchApi<Response<VisitStampGroupCard>>(card(id)),
  create: (input: VisitStampGroupCardInput) => fetchApi<Response<VisitStampGroupCard>>('/api/hq/visit-stamps/cards', { method: 'POST', headers: VISIT_STAMP_CONTRACT, body: JSON.stringify(input) }),
  save: (id: string, input: VisitStampGroupCardInput) => fetchApi<Response<VisitStampGroupCard>>(card(id), { method: 'PUT', headers: VISIT_STAMP_CONTRACT, body: JSON.stringify(input) }),
  stats: (id: string, month: string) => fetchApi<Response<VisitStampGroupStat[]>>(`${card(id)}/stats?${new URLSearchParams({ month })}`),
}
