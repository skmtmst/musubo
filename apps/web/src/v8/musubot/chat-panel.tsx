import { useEffect, useId, useRef, type RefObject } from 'react'
import { Minus, X } from 'lucide-react'
import Button from '@/components/shared/button'
import CopyTextButton from '@/components/shared/copy-text-button'
import IconButton from '@/components/shared/icon-button'
import { TextField } from '@/components/shared/text-field'
import type { Answer } from './answers/answer-types'
import { createStandCharacter, type StandCharacter } from './character'
import type { ChatAction, ChatMessage } from './conversation'
import styles from './musubot.module.css'

const QUESTION_MAX = 200
const RISKY_QUESTION = '取り消せない操作や、お客さまに届く操作が入ることがあります。押す前に確かめてください。'

interface PanelChat {
  messages: ChatMessage[]
  thinking: boolean
  ask: (question: string) => void
  act: (action: ChatAction, label: string) => void
}

/** 取り消せない・お客さまに届く、は見落とすと困るので、ほかの文と分けて目立たせる。 */
const RISKY = /戻せません|戻せない|取り消せません|取り消せない|お客さまに届/

function AnswerText({ answer }: { answer: Answer }) {
  if (answer.kind === 'question') {
    return <>{answer.item.answer}{answer.item.caution ? <span className={styles.warning}>{RISKY_QUESTION}</span> : null}</>
  }
  const { label, what, after, undo, reach, warning } = answer.item
  const notes = [undo, reach].filter((note) => note !== undefined && note !== '').map((note) => `${note}。`.replace(/。。$/, '。'))
  const risks = warning ? [warning] : notes.filter((note) => RISKY.test(note))
  const lines = [what, after, ...notes.filter((note) => !risks.includes(note))].filter(Boolean)
  return <><strong className={styles.answerTitle}>{label}</strong>{lines.join('\n')}{risks.length > 0 ? <span className={styles.warning}>{risks.join('\n')}</span> : null}</>
}

function Message({ message, onAct }: { message: ChatMessage; onAct: PanelChat['act'] }) {
  return (
    <>
      {message.text !== undefined || message.answer ? (
        <div className={message.from === 'user' ? styles.mine : styles.reply}>
          {message.answer ? <AnswerText answer={message.answer} /> : message.text}
        </div>
      ) : null}
      {message.copyable ? <CopyTextButton value={message.text} label="文をコピーする" aria-label="問い合わせの文をコピーする" variant="primary" /> : null}
      {message.caption ? <p className={styles.caption}>{message.caption}</p> : null}
      {message.options ? (
        <div className={styles.options} data-pair={message.pair || undefined}>
          {message.options.map((option) => (
            <Button key={option.label} variant={option.primary ? 'primary' : 'secondary'} align={option.primary || message.pair ? undefined : 'start'} presentation="talk-choice" className={styles.option} onClick={() => onAct(option.action, option.label)}>
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  )
}

/** 会話の窓。画面を見ながら使うので、後ろの画面は押せるままにする。 */
export function ChatPanel({ chat, standRef, focusRef, question, onQuestion, onFold, onClose, onPoint, onRest }: {
  chat: PanelChat
  standRef: RefObject<StandCharacter | null>
  /** 本人が開いた時だけ true。質問欄へ焦点を移したら戻す。 */
  focusRef: RefObject<boolean>
  question: string
  onQuestion: (question: string) => void
  onFold: () => void
  onClose: () => void
  onPoint: () => void
  onRest: () => void
}) {
  const titleId = useId()
  const stage = useRef<SVGSVGElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const { messages, thinking, ask, act } = chat

  useEffect(() => {
    if (!stage.current) return
    const character = createStandCharacter(stage.current)
    standRef.current = character
    character.rise()
    return () => {
      standRef.current = null
      character.destroy()
    }
  }, [standRef])
  useEffect(() => {
    if (!focusRef.current) return
    focusRef.current = false
    // 電話では、開いただけで文字盤が出ないようにする。
    if (window.matchMedia?.('(hover: hover)').matches) field.current?.focus({ preventScroll: true })
  }, [focusRef])
  useEffect(() => {
    const box = log.current
    if (!box) return
    // 長い答えは、頭から読めるように、最後の自分の言葉が見える所で止める。
    const mine = [...box.querySelectorAll<HTMLElement>(`.${CSS.escape(styles.mine)}`)].at(-1)
    box.scrollTop = mine ? Math.max(0, mine.offsetTop - box.offsetTop) : 0
  }, [messages, thinking])

  const send = () => {
    const text = question.trim()
    if (!text) return
    onQuestion('')
    ask(text)
  }
  /** 選んだボタンは消えるので、続きを読める所へ移す（Esc も効くままにする）。 */
  const choose: PanelChat['act'] = (action, label) => {
    act(action, label)
    log.current?.focus({ preventScroll: true })
  }
  return (
    <section className={styles.panel} aria-labelledby={titleId}>
      <div className={styles.stand}><svg ref={stage} viewBox="0 0 190 128" aria-hidden="true" /></div>
      <header className={styles.header}>
        <h2 id={titleId} className={styles.title}>むすぼんに聞く</h2>
        <IconButton variant="plain" aria-label="小さくたたむ" title="小さくたたむ" onClick={onFold}><Minus aria-hidden="true" /></IconButton>
        <IconButton variant="plain" aria-label="会話を閉じる" title="閉じる" onClick={onClose}><X aria-hidden="true" /></IconButton>
      </header>
      <div ref={log} className={styles.log} role="log" aria-live="polite" tabIndex={0} aria-label="会話">
        {messages.map((message) => <Message key={message.id} message={message} onAct={choose} />)}
        {thinking ? <div className={styles.thinking} role="status" aria-label="考えています"><i /><i /><i /></div> : null}
      </div>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
      >
        <TextField ref={field} aria-label="質問" placeholder="困っていることを書く" maxLength={QUESTION_MAX} autoComplete="off" value={question} onChange={(event) => onQuestion(event.target.value)} />
        <Button type="submit" variant="primary">聞く</Button>
      </form>
      <footer className={styles.footer}>
        <Button variant="text" textTone="quiet" onClick={onPoint}>画面のボタンを聞く</Button>
        <Button variant="text" textTone="quiet" onClick={onRest}>しまう</Button>
      </footer>
    </section>
  )
}
