'use client'

/*
 * 一斉配信の「LINE の見え方」のテキストの吹き出し。
 * ★V8（絵 OVCot ②）：本物の LINE の吹き出し（LinePreviewMessage・文字に合わせて伸び縮み）。
 * 差し込みは見本の値（名前＝見本 141・配信日＝今日）で見せる。
 * テーマ指定にかかわらず、現役のLINEの吹き出しを描く。
 */
import type { BroadcastMessageButton } from '@/lib/api'
import type { InsertTokenNames } from '@/components/shared/insert-tokens'
import { LinePreviewMessage, LinePreviewButtons } from '@/components/shared/line-preview'

export default function BroadcastTextBubble({ text, buttons, senderIconUrl, accountName, time = '', tokenNames }: {
  senderIconUrl?:string
  text: string
  buttons: BroadcastMessageButton[]
  accountName?: string
  time?: string
  tokenNames?: InsertTokenNames
}) {

  const name = accountName || '公式アカウント'
  return (
    <div>
      <LinePreviewMessage accountName={name} avatar={senderIconUrl?<img src={senderIconUrl} alt="" width={32} height={32} />:name.slice(0, 1)} time={time} tokenNames={tokenNames}>
        {text.trim() ? text : 'テキストを入力すると表示されます'}
      </LinePreviewMessage>
      <LinePreviewButtons buttons={buttons} tokenNames={tokenNames} />
    </div>
  )
}
