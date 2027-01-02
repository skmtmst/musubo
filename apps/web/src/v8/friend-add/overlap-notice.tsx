import Notice from '@/components/shared/notice'
import { StopFixButton } from '@/components/shared/stop-notice'

/** ほかの設定と対象が重なる時だけ、どちらが送られるかを知らせる。有効にするのは止めない。 */
export function OverlapNotice({ notes, href }: { notes: readonly string[]; href?: string }) {
  if (notes.length === 0) return null
  return <Notice tone="warn" actionLayout="stack-on-narrow" action={href ? <StopFixButton fix={{ label: '友だち追加URLを見直す', href }} /> : undefined}>{notes.join(' ')}</Notice>
}
