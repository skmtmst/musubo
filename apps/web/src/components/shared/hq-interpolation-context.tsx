'use client'
import { createContext, useContext } from 'react'
import type { InterpolationSurface } from '@line-crm/shared'
import type { useMessageInterpolation } from './interpolation-input'

export interface HqInterpolationScope {
  accountId: string | null
  targetAccountIds: string[]
  surface: InterpolationSurface
  interpolation: ReturnType<typeof useMessageInterpolation>
}
export const HqInterpolationContext = createContext<HqInterpolationScope | null>(null)
export const useHqInterpolation = () => useContext(HqInterpolationContext)
