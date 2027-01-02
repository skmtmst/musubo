'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Button from './button'
import Notice from './notice'
import { scrollMotion } from './overlay-utils'

/** 直す場所へ移る・その場で直すボタン。言葉は「画像を選ぶ」のように、すること1つを書く。 */
export type StopFix = { label: string } & ({ href: string } | { onPress: () => void })
/** 止めた理由1つと、直すボタン。理由は「〇〇がありません。」のように文で書く。 */
export type Stop = { message: string; fix?: StopFix }

/**
 * 止めた理由を持つ。直した後に古い理由を残さず、押すたびに帯を出し直して見える所まで動かす。
 * `place` は今いる手順、`solved` は直ったかどうかの印（試しの結果・確認の結果など）。どちらかが変わると消す。
 */
export function useStop(place: string, solved: string) {
  const [shown, setShown] = useState<{ id: number; stop: Stop; keep: boolean } | null>(null)
  const id = useRef(0)
  const clear = useCallback(() => setShown(null), [])
  /** `keep` は、確認を読み直している間も残す理由（サーバーに断られた時）。手順を移れば消える。 */
  const show = useCallback((stop: Stop, keep = false) => { id.current += 1; setShown({ id: id.current, stop, keep }) }, [])
  useEffect(() => { setShown(null) }, [place])
  useEffect(() => { setShown((current) => current?.keep ? current : null) }, [solved])
  return { shown, show, clear }
}

/** 止めた理由を、押した人の目に入る所まで動かす。 */
function showStop(element: HTMLElement | null) { element?.scrollIntoView?.({ behavior: scrollMotion(), block: 'center' }) }

/** 直すボタン。止めた理由の帯と、確認の一覧の足りない行で同じ形を使う。 */
export function StopFixButton({ fix }: { fix: StopFix }) {
  return 'href' in fix
    ? <Button size="compact" href={fix.href}>{fix.label}</Button>
    : <Button type="button" size="compact" onClick={fix.onPress}>{fix.label}</Button>
}

/**
 * 公開・予約・有効にする等を押して止めた時の帯。作る画面はどれもこれを使い、言い方とボタンをそろえる。
 * `action` は「公開」「予約」「有効に」など。「まだ〇〇できません。」を理由の前に付ける。
 */
export default function StopNotice({ action, stop }: { action?: string; stop: Stop }) {
  return <div ref={showStop}><Notice tone="danger" role="alert" actionLayout="stack-on-narrow"
    action={stop.fix ? <StopFixButton fix={stop.fix} /> : undefined}>{`${action ? `まだ${action}できません。` : ''}${stop.message}`}</Notice></div>
}
