'use client'
import { createContext, useContext, type ReactNode } from 'react'

export const PhonePreviewSizingContext = createContext<'content' | 'card'>('content')
/** zoomを器の外へ置き、上の帯・本文・メニューも同じ比率で縮める。 */
export function PhonePreviewScale({ enabled, scale, children }: { enabled: boolean; scale: number; children: ReactNode }) {
  const sizing = useContext(PhonePreviewSizingContext)
  return enabled ? <div data-phone-preview-sizing={sizing} data-phone-preview-scale={scale} style={{ zoom: scale, width: 'max-content', marginInline: 'auto' }}>{children}</div> : children
}
