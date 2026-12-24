'use client'

import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import type { UnsettledWrite } from './unsettled-writes'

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
  const retry = unknown && !write.refused && onRetry
  const text = unsettledText(write, what)
  const actions = unknown ? <>
    {retry ? <Button variant="secondary" size="compact" busy={busy} onClick={onRetry}>確かめる</Button> : null}
    <Button variant="secondary" size="compact" onClick={onReload}>画面を読み直す</Button>
  </> : undefined
  return <Notice tone="warn" statusWord={false} heading={text.lead} message={text.message} action={actions} />
}

/**
 * カードの設定の保存の後の帯。結果が分からない時と、保存の後に一覧を読めなかった時に出す。
 * 操作は［画面を読み直す］だけ（canAct の人だけ）。入力中の下書きが消えることは、今ある離脱の確認が知らせる。
 */
export function CardSaveNotice({ state, canAct, onReload }: { state: CardSaveState; canAct: boolean; onReload: () => void }) {
  const text = CARD_SAVE_TEXT[state]
  return <Notice tone={state === 'created' ? 'info' : 'warn'} statusWord={false} heading={text.lead} message={text.message}
    action={canAct && state !== 'created' ? <Button variant="secondary" size="compact" onClick={onReload}>画面を読み直す</Button> : undefined} />
}

/** unknown＝結果が分からない、unread＝保存できたが一覧を読めない、created＝同じ鍵のカードがすでにあり、今の内容を出した。 */
export type CardSaveState = 'unknown' | 'unread' | 'created'

export const CARD_SAVE_TEXT: Record<CardSaveState, { lead: string; message: string }> = {
  unknown: { lead: '保存の結果が分かりません', message: '画面を読み直して、カードの内容を見てください' },
  unread: { lead: '保存しました', message: 'カードの一覧を読み込めませんでした。画面を読み直してください' },
  created: { lead: 'このカードはすでに作られています', message: '今の内容を表示しています。内容を見てから、必要なら変えて保存してください' },
}
