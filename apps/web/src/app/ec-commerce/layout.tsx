'use client'

import type { ReactNode } from 'react'
import StyleGate, { EC_COMMERCE_ROUTE } from '@/components/shared/style-gate'

/** メニューを経由せずURLを開いた場合も、EC を選び終えた店以外には画面を出さず、共通の案内を出す。 */
export default function EcCommerceLayout({ children }: { children: ReactNode }) {
  return <StyleGate route={EC_COMMERCE_ROUTE}>{children}</StyleGate>
}
