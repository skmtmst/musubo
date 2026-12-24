import { formatNumber } from '@/lib/format'
import { linkProblemText, type StatementNoticeState } from './statement-memory'

/** LINEの知らせの再送の結果。失敗（送れなかったと分かった）と、結果を確認できない（返事が無い）を混ぜない。 */
export type StatementResendOutcome = {
  resent: number
  /** 送れなかったと分かった人。 */
  failed: Array<{ name: string; reason: string }>
  /** 返事が無く、送り直せたか分からない人。 */
  uncertain: string[]
  /** 送り直しても、LINEが届けられなかった人の数。 */
  undelivered: number
  /** 送り直しても、届いたかLINEから確かめられない人の数。 */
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

/** 再送した画面に出す知らせ。2行で切れるので、名前と理由は一覧の上の案内に任せ、種類が混ざる時は人数だけを並べる。 */
export function resendToastText(outcome: StatementResendOutcome): string {
  const count = (value: number) => formatNumber(value)
  const others = outcome.uncertain.length + outcome.undelivered + outcome.unknown + outcome.skipped
  if (others === 0) return resendFailureText(outcome) || (outcome.resent > 0 ? `${count(outcome.resent)} 人分のLINEの知らせを送り直しました。` : '')
  const sentences = [
    outcome.resent > 0 ? { n: outcome.resent, word: '送り直した', only: '' } : null,
    outcome.failed.length > 0 ? { n: outcome.failed.length, word: '失敗', only: '' } : null,
    outcome.uncertain.length > 0 ? { n: outcome.uncertain.length, word: '送り直せたか確認できない', only: '人分はLINEの知らせを送り直せたか確認できませんでした。' } : null,
    outcome.undelivered > 0 ? { n: outcome.undelivered, word: '届いていない', only: '人分のLINEの知らせは届いていません。' } : null,
    outcome.unknown > 0 ? { n: outcome.unknown, word: '届いたか確認できない', only: '人分はLINEの知らせが届いたか確認できませんでした。' } : null,
    outcome.skipped > 0 ? { n: outcome.skipped, word: 'つながっていない', only: '人はLINEにつながっていないため知らせていません。' } : null,
  ].filter((item) => item !== null)
  if (sentences.length === 1) return `${count(sentences[0]!.n)} ${sentences[0]!.only}`
  return `LINEの知らせ：${sentences.map((item) => `${item.word} ${count(item.n)} 人`).join('・')}`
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

type NoticeRecord = StatementNoticeState & { affiliateName: string; uncertain: boolean }

/** 発行済みの明細のうち、LINEの知らせに確かめることがある人の見出し。 */
export function unnotifiedHeading(records: NoticeRecord[]): string {
  const total = formatNumber(records.length)
  const skipped = records.filter((item) => item.status === 'skipped').length
  const unconfirmed = records.filter((item) => item.uncertain || item.preparing || item.status === 'unknown').length
  const undelivered = records.length - skipped - unconfirmed
  if (records.every((item) => item.preparing)) return `${total} 人分の支払明細かLINEの知らせを処理しています。少し待って読み直してください。`
  if (records.every((item) => item.unrecorded)) return `${total} 人分の支払明細は発行済みですが、LINEで知らせたかの記録がありません。`
  if (skipped === records.length) return `${total} 人分の支払明細は発行済みですが、LINEにつながっていないため知らせていません。`
  if (undelivered === records.length) return `${total} 人分の支払明細は発行済みですが、LINEの知らせが届いていません。`
  if (unconfirmed === records.length) return `${total} 人分の支払明細は発行済みですが、LINEの知らせの送達を確認できていません。`
  const parts = [
    undelivered > 0 ? `届いていない ${formatNumber(undelivered)} 人` : '',
    unconfirmed > 0 ? `届いたか確認できない ${formatNumber(unconfirmed)} 人` : '',
    skipped > 0 ? `つながっていない ${formatNumber(skipped)} 人` : '',
  ].filter(Boolean)
  return `${total} 人分のLINEの知らせを確かめてください（${parts.join('・')}）。明細は発行済みです。`
}

/** 1人分の案内。何が起きたかと、送り直せるかどうかを1行で伝える。 */
export function unnotifiedLine(item: NoticeRecord): string {
  if (item.uncertain) return `${item.affiliateName}：返事が無く、送り直せたか確認できませんでした（状態を読み直すまで送り直しません）`
  if (item.preparing) return `${item.affiliateName}：明細か知らせを処理している途中です（少し待って読み直してください）`
  if (item.status === 'skipped') return `${item.affiliateName}：LINEにつながっていないため知らせていません（明細は作成済みです）`
  if (item.unrecorded) return `${item.affiliateName}：知らせたかは記録がありません（二重送信を防ぐため送り直しません）`
  if (item.status === 'unknown') return `${item.affiliateName}：通信が切れたため届いたか確認できませんでした（二重送信を防ぐため自動では送り直しません）`
  if (item.link) return `${item.affiliateName}：${linkProblemText(item.link)}。知らせは送れません（明細は作成済みです）`
  return item.retryable
    ? `${item.affiliateName}：LINEの一時エラーで知らせを送れませんでした（明細は作成済みです）`
    : `${item.affiliateName}：LINEの送信先を確認できず知らせを送れませんでした（明細は作成済みです）`
}
