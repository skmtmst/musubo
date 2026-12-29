'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import Button from '@/components/shared/button'
import { isImeComposing } from '@/components/shared/ime'
import { defaultTitleForPath, documentTitleForPath } from '@/lib/page-title'
import { readStaffIdentity, subscribeStaffIdentity } from '@/lib/staff-identity-state'
import type { StandCharacter } from './character'
import { ChatPanel } from './chat-panel'
import { CornerHome } from './corner-home'
import { FoldedBar } from './folded-bar'
import styles from './musubot.module.css'
import { PointOverlay } from './point-overlay'
import type { PressedElement } from './pressed-element'
import { SmallFace } from './small-face'
import { useSurroundings } from './surroundings'
import { useDestinations } from './use-destinations'
import { useMusubotChat, type Play } from './use-musubot-chat'

type View = 'home' | 'chat' | 'folded' | 'pointing' | 'resting'

/** 引っこんでもらったことは、このブラウザで覚えておく。 */
const RESTING_KEY = 'musubot-resting'
const PHONE_TAB_HEIGHT = 56

function readResting(): boolean {
  try { return window.localStorage.getItem(RESTING_KEY) === '1' } catch { return false }
}

function rememberResting(resting: boolean): void {
  try {
    if (resting) window.localStorage.setItem(RESTING_KEY, '1')
    else window.localStorage.removeItem(RESTING_KEY)
  } catch { /* 覚えられないブラウザでは、次に開いた時にまた出る。 */ }
}

function RestingTab({ onOpen }: { onOpen: () => void }) {
  return (
    <div className={styles.restingTab} onClick={onOpen}>
      <Button variant="text" fullWidth aria-label="むすぼんを呼ぶ" title="むすぼんを呼ぶ"><SmallFace /></Button>
    </div>
  )
}

export function MusubotWidget({ surface, screen, away }: { surface: 'desktop' | 'phone'; screen: string; away: boolean }) {
  const [view, setView] = useState<View>(() => (readResting() ? 'resting' : 'home'))
  const recheck = useRef<() => void>(() => {})
  const stand = useRef<StandCharacter | null>(null)
  const identity = useSyncExternalStore(subscribeStaffIdentity, readStaffIdentity, () => null)
  const screenName = defaultTitleForPath(screen) || documentTitleForPath(screen, '')
  const host = useRef<HTMLDivElement>(null)
  const moveFocus = useRef(false)
  /** 本人が会話を開いた時だけ、質問欄へ焦点を移す。隠れて戻った時は、画面で書いている人の邪魔をしない。 */
  const focusQuestion = useRef(false)
  /** たたんでも隠れても、書きかけの質問を残す。 */
  const [question, setQuestion] = useState('')
  const { lift, tucked, hidden, ready } = useSurroundings({
    active: !away && view !== 'pointing',
    shape: view === 'pointing' ? 'home' : view,
    phone: surface === 'phone',
    floor: surface === 'phone' && view !== 'chat' ? PHONE_TAB_HEIGHT : 0,
    host,
    onChange: () => recheck.current(),
  })

  const play = useCallback<Play>((move, face, loop) => stand.current?.play(move, face, loop), [])
  /** 本人の操作で姿を変えた時は、押した物が消えるので、出てきた姿へ焦点を移す。 */
  const show = useCallback((next: View) => {
    moveFocus.current = true
    setView(next)
  }, [])
  useEffect(() => {
    if (moveFocus.current && view !== 'chat' && view !== 'pointing') host.current?.querySelector('button')?.focus({ preventScroll: true })
    moveFocus.current = false
  }, [view])
  const close = useCallback(() => show('home'), [show])
  const fold = useCallback(() => setView('folded'), [])
  const goHome = useCallback(() => setView('home'), [])
  const destinations = useDestinations({ screen, phone: surface === 'phone', identity, onMoved: fold, onHanded: goHome })
  const chat = useMusubotChat({ screen, screenName, play, destinations })
  const { messages, welcome, askPressed } = chat

  const open = useCallback(() => {
    rememberResting(false)
    focusQuestion.current = true
    setView('chat')
    if (messages.length === 0) void welcome()
  }, [messages.length, welcome])
  const rest = useCallback(() => {
    rememberResting(true)
    show('resting')
  }, [show])
  const onPressed = useCallback((pressed: PressedElement) => {
    focusQuestion.current = true
    setView('chat')
    void askPressed(pressed)
  }, [askPressed])

  useEffect(() => {
    if (away || view !== 'chat') return
    const onKeyDown = (event: KeyboardEvent) => {
      // 上に窓が開いている時の Esc は、その窓を閉じるために使う。
      if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event) || document.querySelector('[aria-modal="true"]')) return
      if (event.target instanceof Element && event.target.closest('[data-musubot]')) close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [away, close, view])

  if (away || hidden) return null
  return (
    <div
      ref={host}
      className={styles.host}
      data-musubot=""
      data-surface={surface}
      data-view={view}
      data-unplaced={!ready || undefined}
      data-tucked={(tucked && view !== 'chat' && view !== 'pointing') || undefined}
      style={{ '--mbot-lift': `${view === 'pointing' ? 0 : lift}px` } as React.CSSProperties}
    >
      {view === 'home' ? <CornerHome onOpen={open} recheckRef={recheck} /> : null}
      {view === 'resting' ? <RestingTab onOpen={open} /> : null}
      {view === 'folded' ? <FoldedBar onOpen={open} onClose={close} /> : null}
      {view === 'pointing' ? <PointOverlay onPressed={onPressed} onCancel={open} /> : null}
      {view === 'chat' ? (
        <ChatPanel
          chat={chat}
          standRef={stand}
          focusRef={focusQuestion}
          question={question}
          onQuestion={setQuestion}
          onFold={() => show('folded')}
          onClose={close}
          onPoint={() => setView('pointing')}
          onRest={rest}
        />
      ) : null}
    </div>
  )
}
