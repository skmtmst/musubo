'use client'

import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { retryable, type UnsettledWrite } from './unsettled-writes'

/** ページを再読み込みする（控えはメモリの中だけなので消え、一覧と記録は送った後に読んだ物になる）。入力中の下書きは、今ある離脱の確認が守る。 */
export function reloadPage(): void {
  window.location.reload()
}

/**
 * 帯の文。what は「前の押印（○○さん・2 個）」のような、何の書き込みか。2文の時は文の切れ目で2行にする（lead が1行目）。
 * 同じ鍵で確かめられる時（押印・旧特典の使用で、まだ断られていない）はその案内、それ以外は読み直して見る案内。
 */
export function unsettledText(write: UnsettledWrite, what: string): { lead?: string; message: string } {
  if (write.phase !== 'unknown') return { message: `${what}の結果を確かめています` }
  const lead = `${what}の結果が分かりません`
  // カードを作る保存は、どこまで入ったか分からないので、同じ文で読み直して見てもらう。
  if (write.kind === 'card-create') return { lead: '保存の結果が分かりません', message: '画面を読み直して、カードの内容を見てください' }
  if (write.refused) return { lead, message: '読み直して、記録に出ているか見てください' }
  return { lead, message: write.kind === 'legacy-use' ? '同じ特典と理由で決めると、二重に使わずに確かめます' : '［確かめる］を押すと、同じ内容で確かめます' }
}

/**
 * 結果が分かっていない書き込みの帯。操作は canAct の人だけに出す（閲覧のみは文だけ）。
 * ［確かめる］＝同じ組・同じ鍵で送る（押印だけ。断られた後は出さない）。［画面を読み直す］＝不明の時はいつでも。
 */
export function UnsettledNotice({ write, what, canAct, busy, onRetry, onReload }: {
  write: UnsettledWrite
  what: string
  canAct: boolean
  busy?: boolean
  /** 同じ組・同じ鍵で送る（帯から再送できる種類だけ）。 */
  onRetry?: () => void
  /** ［画面を読み直す］。画面は reloadPage を渡す。 */
  onReload: () => void
}) {
  const unknown = canAct && write.phase === 'unknown'
  const retry = unknown && retryable(write.kind) && !write.refused && onRetry
  const text = unsettledText(write, what)
  const actions = unknown ? <>
    {retry ? <Button variant="secondary" size="compact" busy={busy} onClick={onRetry}>確かめる</Button> : null}
    <Button variant="secondary" size="compact" onClick={onReload}>画面を読み直す</Button>
  </> : undefined
  return <Notice tone="warn" statusWord={false} heading={text.lead} message={text.message} action={actions} />
}
