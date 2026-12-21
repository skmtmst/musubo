import type { ReactNode } from 'react'

/** 右欄は見本→補助情報。箱を増やさず、既存の余白と開閉をそのまま使う。 */
export function PreviewFirst({ preview, children }: { preview: ReactNode; children?: ReactNode }) {
  return <>{preview}{children}</>
}
