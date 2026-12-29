import { fetchApi } from '@/lib/api/transport/request'
import type { RewardRate } from '@/v8/agency/public/kit/index'

export type OpsRates = {
  agencyReward: RewardRate & { updatedAt: string | null; updatedBy: string | null; customAgencies: number }
  /** LINE のデリバリーで、商品の代金にかける率。まだ持たないサーバーでは届かない。 */
  delivery?: { percent: number | null; updatedAt: string | null; updatedBy: string | null }
}
type Reply<T> = { success: true; data: T } | { success: false; error?: string }

export async function loadRates(): Promise<OpsRates> {
  const result = await fetchApi<Reply<OpsRates>>('/api/ops/rates')
  if (!result.success) throw new Error(result.error || '読み込めませんでした')
  return result.data
}

/** デリバリーの利用料を変える。変えた後の注文から効く。 */
export async function saveDeliveryRate(change: { percent: number; reason: string }): Promise<void> {
  const result = await fetchApi<Reply<null>>('/api/ops/rates/delivery', { method: 'PUT', body: JSON.stringify(change) })
  if (!result.success) throw new Error(result.error || '保存できませんでした')
}
