import { useEffect, useRef, type RefObject } from 'react'
import IconButton from '@/components/shared/icon-button'
import { createCornerCharacter } from './character'
import styles from './musubot.module.css'
import { hasRoomToStroll } from './surroundings'

const TYPING = 'input, textarea, select, [contenteditable="true"]'

/** ふだんの姿。丸窓に住み、足元が空いている時だけ外へ出て歩く。 */
export function CornerHome({ onOpen, recheckRef }: { onOpen: () => void; recheckRef: RefObject<() => void> }) {
  const svg = useRef<SVGSVGElement>(null)
  useEffect(() => {
    if (!svg.current) return
    const character = createCornerCharacter(svg.current, { canStepOut: hasRoomToStroll })
    recheckRef.current = () => character.recheck()
    // 書いている間は気が散らないよう、大きく動かない。
    const onFocus = (event: FocusEvent) => character.setBusy(event.type === 'focusin' && event.target instanceof Element && event.target.matches(TYPING))
    document.addEventListener('focusin', onFocus)
    document.addEventListener('focusout', onFocus)
    character.setBusy(document.activeElement?.matches(TYPING) ?? false)
    return () => {
      recheckRef.current = () => {}
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('focusout', onFocus)
      character.destroy()
    }
  }, [recheckRef])
  return (
    <div className={styles.home}>
      <svg ref={svg} viewBox="0 0 230 210" aria-hidden="true" className={styles.corner} />
      {/* キャラのどこを押しても開く。読み上げとキーボードは、中の「?」のボタンを使う。 */}
      <div className={styles.call} onClick={onOpen}>
        <div className={styles.callButton}>
          <IconButton variant="plain" aria-label="むすぼんに聞く" title="むすぼんに聞く">
            <span aria-hidden="true" className={styles.mark}>?</span>
          </IconButton>
        </div>
      </div>
    </div>
  )
}
