'use client'

import LinePreview, { LinePreviewMessage } from '@/components/shared/line-preview'
import { LinePreviewInsertBlank, LinePreviewInserted } from '@/components/shared/line-preview-inserted'
import MusuboMark from '@/components/shared/musubo-mark'
import { COMMON_VAR_VALUE_REQUIRED } from '@/lib/common-vars'
import styles from './insert-preview.module.css'

/** 何を入れるとどう出るかの例。種別ごとに、その種別で保存できる形で書く。 */
const EXAMPLES: Record<string, { name: string; value: string }> = {
  text: { name: '営業時間', value: '11:00〜22:00' },
  long_text: { name: '駐車場の案内', value: '店の裏に3台あります。満車の時は、近くの駐車場をご利用ください。' },
  number: { name: '今日の残り席', value: '5' },
  url: { name: '予約ページ', value: 'https://example.com/reserve' },
  image: { name: 'お店のロゴ', value: 'https://example.com/logo.png' },
  date: { name: '次の休業日', value: '2026-09-16' },
  datetime: { name: '受付の締切', value: '2026-09-16T10:00' },
  boolean: { name: '駐車場の有無', value: 'true' },
}
/** 送る側は入れた文字をそのまま差し込む。見た目から想像しにくい種別だけ、届く形を添える。 */
const DELIVERED_AS: Record<string, string> = {
  image: '文章の中では、画像ではなく、URLの文字が届きます。',
  date: 'この文字のまま届きます。',
  datetime: 'この文字のまま届きます。',
  boolean: 'この文字のまま届きます。',
}
/** 長い文・URLは、文の途中に挟まず次の行に出す。 */
const onOwnLine = (type: string, value: string) => ['long_text', 'url', 'image'].includes(type) || value.includes('\n')

/** 共通情報を差し込んだ文が、お客さまのLINEでどう見えるか。作る画面と編集の画面で同じ物を使う。 */
export default function CommonVarInsertPreview({ accountName, caption, name, type, typeLabel, value }: {
  accountName: string; caption?: string; name: string; type: string; typeLabel: string; value: string
}) {
  const shownName = name.trim()
  const filled = value.trim() !== ''
  const example = EXAMPLES[type] ?? EXAMPLES.text
  const title = shownName || <LinePreviewInsertBlank>共通情報名</LinePreviewInsertBlank>
  const body = filled ? <LinePreviewInserted>{value}</LinePreviewInserted> : <LinePreviewInsertBlank>中身</LinePreviewInsertBlank>
  return <div className={styles.preview}>
    <LinePreview caption={caption} accountName={accountName} note="差し込んだときの見え方です。名前と中身を入れると、ここが変わります。">
      <LinePreviewMessage accountName={accountName} avatar={<MusuboMark />} time="10:00">
        {onOwnLine(type, value)
          ? <>{'いつもありがとうございます。\n'}{title}{'はこちらです。\n'}{body}</>
          : <>{'いつもありがとうございます。\n'}{title}{'は '}{body}{' です。'}</>}
      </LinePreviewMessage>
    </LinePreview>
    <p className={styles.note} data-common-var-preview-note>
      {filled
        ? `緑の所が、共通情報${shownName ? `「${shownName}」` : ''}（${typeLabel}）に置き換わった所です。ほかの文は例です。${DELIVERED_AS[type] ?? ''}`
        : shownName
          ? `中身を入れると、点線の所に出ます（例：${example.value}）。${COMMON_VAR_VALUE_REQUIRED.has(type) ? '' : '空のまま使うと、ここには何も出ません。'}`
          : `例：共通情報名に「${example.name}」、中身に「${example.value}」と入れると、点線の所がその文字に変わります。`}
    </p>
  </div>
}
