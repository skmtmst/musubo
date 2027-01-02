import { redirect } from 'next/navigation'

/** 前の「利用条件」の場所。いまは「申込アカウント」の中のタブ。 */
export default function OpsPricingConditionsPage() {
  redirect('/ops/applications?tab=conditions')
}
