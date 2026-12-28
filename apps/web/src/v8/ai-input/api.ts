import type { AiValues } from '@line-crm/shared'
import { fetchApi } from '@/lib/api'

type Result<T> = { success: true; data: T }
const post = <T,>(path: string, body: unknown) => fetchApi<Result<T>>(`/api/ai-inputs/${path}`, { method: 'POST', body: JSON.stringify(body), keepalive: true }).then((res) => res.data)

/** 権限が無い時は、画面の名前だけが返る。中身は返らない。 */
export type AiInputOpened =
  | { screen: string; accountId: string; allowed: false }
  | { screen: string; accountId: string; allowed: true; items: AiValues[]; next: number }

export const aiInputApi = {
  open: (id: string) => post<AiInputOpened>('open', { id }),
  claim: (id: string, index: number) => post<{ claim: string }>('claim', { id, index }),
  settle: (id: string, claim: string, saved: boolean) => post<{ next: number; total: number }>('settle', { id, claim, saved }),
}
