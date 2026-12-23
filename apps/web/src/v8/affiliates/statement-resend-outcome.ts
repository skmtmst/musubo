import { formatNumber } from '@/lib/format'

/** LINEの知らせの再送の結果。失敗（送れなかったと分かった）と、結果を確認できない（返事が無い）を混ぜない。 */
export type StatementResendOutcome = {
  resent: number
  /** 送れなかったと分かった人。 */
  failed: Array<{ name: string; reason: string }>
  /** 返事が無く、送り直せたか分からない人。 */
  uncertain: string[]
  /** 送り直したが、LINEが届けられなかった人の数。 */
  undelivered: number
  /** 送り直したが、届いたかLINEから確かめられない人の数。 */
  unknown: number
  skipped: number
}

const reasons = (items: StatementResendOutcome['failed']) => items.map((item) => `${item.name}（${item.reason}）`).join('・')

export function resendHasProblem(outcome: StatementResendOutcome): boolean {
  return outcome.failed.length + outcome.uncertain.length + outcome.undelivered + outcome.unknown > 0
}

/** 失敗の帯に出す文。確認できない人は帯の下の案内が持つので、ここには入れない。 */
export function resendFailureText(outcome: StatementResendOutcome): string {
  if (outcome.failed.length === 0) return ''
  if (outcome.resent > 0) {
    return `${formatNumber(outcome.resent)} 人分のLINEの知らせを送り直しましたが、${formatNumber(outcome.failed.length)} 人分は失敗しました：${reasons(outcome.failed)}。`
  }
  if (outcome.uncertain.length + outcome.undelivered + outcome.unknown > 0) {
    return `${formatNumber(outcome.failed.length)} 人分のLINEの知らせの送り直しに失敗しました：${reasons(outcome.failed)}。`
  }
  return `LINEの知らせの送り直しに失敗しました：${reasons(outcome.failed)}。`
}

/** 送り直した画面に出す知らせ。 */
export function resendToastText(outcome: StatementResendOutcome): string {
  const lines: string[] = []
  const failure = resendFailureText(outcome)
  if (failure) lines.push(failure)
  else if (outcome.resent > 0) lines.push(`${formatNumber(outcome.resent)} 人分のLINEの知らせを送り直しました。`)
  if (outcome.uncertain.length > 0) {
    lines.push(`${formatNumber(outcome.uncertain.length)} 人分はLINEの知らせを送り直せたか確認できませんでした（${outcome.uncertain.join('・')}）。明細の状態を読み直して確かめてください。`)
  }
  if (outcome.undelivered > 0) lines.push(`${formatNumber(outcome.undelivered)} 人分のLINEの知らせは届いていません。`)
  if (outcome.unknown > 0) lines.push(`${formatNumber(outcome.unknown)} 人分はLINEの知らせが届いたか確認できませんでした。`)
  if (outcome.skipped > 0) lines.push(`LINEにつながっていない ${formatNumber(outcome.skipped)} 人には知らせていません。`)
  return lines.join('')
}

/** ほかの店へ切り替えた後に出す、1行の知らせ。 */
export function resendAwayParts(outcome: StatementResendOutcome): string[] {
  const parts: string[] = []
  if (outcome.resent > 0) parts.push(`${formatNumber(outcome.resent)} 人分を送り直しました`)
  if (outcome.failed.length > 0) parts.push(`${formatNumber(outcome.failed.length)} 人分は失敗（${outcome.failed.map((item) => item.name).join('・')}）`)
  if (outcome.uncertain.length > 0) parts.push(`${formatNumber(outcome.uncertain.length)} 人分は送り直せたか未確認（${outcome.uncertain.join('・')}）`)
  if (outcome.undelivered > 0) parts.push(`${formatNumber(outcome.undelivered)} 人分は未達のまま`)
  if (outcome.unknown > 0) parts.push(`${formatNumber(outcome.unknown)} 人分は送達未確認`)
  if (outcome.skipped > 0) parts.push(`LINEにつながっていない ${formatNumber(outcome.skipped)} 人には知らせていません`)
  return parts
}

type NoticeRecord = { status: 'failed' | 'unknown' | 'skipped'; retryable: boolean; uncertain: boolean }

/** 発行済みの明細のうち、LINEの知らせに確かめることがある人の見出し。 */
export function unnotifiedHeading(records: NoticeRecord[]): string {
  const total = formatNumber(records.length)
  const skipped = records.filter((item) => item.status === 'skipped').length
  const unconfirmed = records.filter((item) => item.uncertain || item.status === 'unknown').length
  const undelivered = records.length - skipped - unconfirmed
  if (skipped === records.length) return `${total} 人分の支払明細は発行済みですが、LINEにつながっていないため知らせていません。`
  if (undelivered === records.length) return `${total} 人分の支払明細は発行済みですが、LINEの知らせが届いていません。`
  if (unconfirmed === records.length) return `${total} 人分の支払明細は発行済みですが、LINEの知らせの送達を確認できていません。`
  const parts = [
    undelivered > 0 ? `届いていない ${formatNumber(undelivered)} 人` : '',
    unconfirmed > 0 ? `届いたか確認できない ${formatNumber(unconfirmed)} 人` : '',
    skipped > 0 ? `LINEにつながっていない ${formatNumber(skipped)} 人` : '',
  ].filter(Boolean)
  return `${total} 人分の支払明細は発行済みですが、LINEの知らせを確かめてください（${parts.join('・')}）。`
}
