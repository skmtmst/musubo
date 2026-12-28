import { Fragment, memo } from 'react'
import TextLink from './text-link'
import styles from './linked-text.module.css'

/** 文の終わりの句読点と、開いていない閉じかっこは、URL に含めない。 */
function splitTail(value: string): [url: string, tail: string] {
  let end = value.length
  for (; end > 0; end -= 1) {
    const last = value[end - 1]!
    if (/[.,;:!?'"]/.test(last)) continue
    if ((last === ')' && !value.slice(0, end - 1).includes('(')) || (last === ']' && !value.slice(0, end - 1).includes('['))) continue
    break
  }
  return [value.slice(0, end), value.slice(end)]
}

/** 日本語は、区切り（/ = _ - #）のすぐ後に漢字かカタカナで始まる時だけ、URL の続きとみなす。 */
const URL_TEXT = /(https?:\/\/(?:[\x21-\x3b\x3d\x3f-\x7e]|(?<=[/=_#-])[ァ-ヶ一-龠々][ぁ-んァ-ヶー一-龠々]*)+)/gi

/** 文の中の URL を、別のタブで開くリンクにする。https と http だけを対象にし、文字は変えない。 */
function LinkedText({ text }: { text: string }) {
  const parts = text.split(URL_TEXT)
  if (parts.length === 1) return text
  return parts.map((part, index) => {
    if (index % 2 === 0) return <Fragment key={index}>{part}</Fragment>
    const [url, tail] = splitTail(part)
    return URL.canParse(url) ? <Fragment key={index}><TextLink external inline className={styles.link} href={url}>{url}</TextLink>{tail}</Fragment> : <Fragment key={index}>{part}</Fragment>
  })
}

/** 長いメールを、会話を描き直すたびに調べ直さない。 */
export default memo(LinkedText)
