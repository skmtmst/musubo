import { fetchApi } from '@/lib/api/transport/request'
import type { RewardRate } from '@/v8/agency/public/kit/index'

export type OpsRates = {
  agencyReward: RewardRate & { updatedAt: string | null; updatedBy: string | null; customAgencies: number }
}
type Reply<T> = { success: true; data: T } | { success: false; error?: string }

export async function loadRates(): Promise<OpsRates> {
  const result = await fetchApi<Reply<OpsRates>>('/api/ops/rates')
  if (!result.success) throw new Error(result.error || '読み込めませんでした')
  return result.data
}
