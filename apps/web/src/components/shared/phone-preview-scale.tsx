import type { ReactNode } from 'react'
/** zoomを器の外へ置き、上の帯・本文・メニューも同じ比率で縮める。 */
export function PhonePreviewScale({ enabled, scale, children }: { enabled: boolean; scale: number; children: ReactNode }) {
  return enabled ? <div data-phone-preview-scale={scale} style={{ zoom: scale, width: 'max-content', marginInline: 'auto' }}>{children}</div> : children
}
