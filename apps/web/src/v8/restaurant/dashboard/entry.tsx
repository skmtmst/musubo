'use client'
import { useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import StyleGate, { AllStoresGate, RESTAURANT_DASHBOARD_ROUTE } from '@/components/shared/style-gate'
import { StyleDashboard } from '@/v8/style-dashboard/public/style-dashboard/index'
import StoresDashboardV8 from './stores'

/**
 * 飲食店の入口。`?view=stores` のときは全店の一覧（CHz31）、それ以外は飲食の業種ダッシュボード（NqAvL）。
 * 全店の一覧は統括の条件（全アカウントを見られる人）で、店ごとの画面は選んでいる店のスタイルで開けるかを決める。
 */
export default function RestaurantDashboard() {
  const params = useSearchParams()
  const styleLocksRef = useRef({ targets: new Set<string>(), viewOps: new Set<string>(), closureSaves: new Set<string>() })
  return params.get('view') === 'stores'
    ? <AllStoresGate><StoresDashboardV8 /></AllStoresGate>
    : <StyleGate route={RESTAURANT_DASHBOARD_ROUTE}><StyleDashboard style="restaurant" inFlightLocks={styleLocksRef.current} /></StyleGate>
}
