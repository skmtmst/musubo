import { api } from '@/lib/api'

export type LineAdditionBlock = 'termination' | 'individual_quote'

/** 汎用の見積もりエラーだけで理由を決めず、既存の請求概要で確かめる。 */
export async function readLineAdditionBlock(): Promise<LineAdditionBlock | null> {
  try {
    const result = await api.hqBilling.summary({ cache: 'no-store' })
    const pricing = result.success ? result.data.newPricing : null
    if (!pricing) return null
    if (pricing.terminationPhase === 'scheduled' || pricing.terminationPhase === 'ending') return 'termination'
    return pricing.activeLines.length >= 10 && !pricing.quoteId ? 'individual_quote' : null
  } catch { return null }
}
