'use client'
import { createContext, useContext } from 'react'
import type { InterpolationCandidate, InterpolationSurface } from '@line-crm/shared'
import type { useMessageInterpolation } from './interpolation-input'

export interface HqInterpolationScope {
  accountId: string | null
  targetAccountIds: string[]
  surface: InterpolationSurface
  interpolation: ReturnType<typeof useMessageInterpolation>
  /** 選んだお店の定義そのまま。保存済みの「お店の定義を指す差し込み」が使えるかを確かめる。 */
  storeCandidates: readonly InterpolationCandidate[]
  /** 同じ画面のお店を選ぶ欄が、自分を開く処理を渡す。戻り値で外す。 */
  registerStoreChooser: (open: () => void) => () => void
}
export const HqInterpolationContext = createContext<HqInterpolationScope | null>(null)
export const useHqInterpolation = () => useContext(HqInterpolationContext)
