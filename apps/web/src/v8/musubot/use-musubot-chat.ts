import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultTitleForPath } from '@/lib/page-title'
import type { Answer } from './answers/answer-types'
import { findPressedButton, hasFixedLabel } from './answers/button-match'
import { loadQuestions, loadScreenButtons, type ScreenButtons } from './answers/library'
import { featureOfScreen, leadsElsewhere } from './answers/screen-feature'
import { answersAbout, selectReply } from './answers/select-reply'
import type { MusubotFace, MusubotMove } from './character'
import { addMessages, answerMessages, chooseMessages, inquiryFrom, pickOption, remainingAnswers, topicMessages, type ChatAction, type ChatMessage, type ChatOption, type NewMessage } from './conversation'
import { currentStyle } from './current-style'
import type { PressedElement } from './pressed-element'

export type Play = (move: MusubotMove, face: MusubotFace, loop?: boolean) => void

export interface ChatDestinations {
  /** 問い合わせページを開ける人か。店だけの担当者は開けないので、渡す文を出す。 */
  canOpenInquiry: boolean
  /** 未保存の確認で「残る」を選んだ時は、`onLeave` を呼ばない。渡せなかった時は false で呼ぶ。 */
  openInquiry: (draft: { subject: string; body: string }, onLeave: (handed: boolean) => void) => void
  canOpen: (href: string) => boolean
  go: (href: string) => void
  /** 電話用の画面からは、PC用の画面へ移ることになる。 */
  phone: boolean
}

/** 考えている姿が一瞬で消えないようにする長さ。 */
const THINKING_MS = 450
const LOAD_FAILED = '回答を読み込めませんでした。少し待ってから、もう一度聞いてください。'
const noneOfThese = (shown: Answer[] = [], question?: string): ChatOption => ({ label: 'どれもちがう', action: { type: 'none-of-these', question, shown } })

const wait = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms) })

export function useMusubotChat({ screen, screenName, play, destinations }: { screen: string; screenName: string; play: Play; destinations: ChatDestinations }) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [thinking, setThinking] = useState(false)
  // 答えを待つ間に別のことを聞かれたら、前の答えは出さない。
  const turn = useRef(0)
  const latest = useRef({ screen, screenName, play, destinations, messages })
  useEffect(() => { latest.current = { screen, screenName, play, destinations, messages } })
  useEffect(() => () => { turn.current += 1 }, [])

  const say = useCallback((...added: NewMessage[]) => setMessages((current) => addMessages(current, added)), [])

  const contact = useCallback(() => {
    latest.current.play('trouble', 'trouble')
    if (latest.current.destinations.canOpenInquiry) {
      say({ from: 'bot', text: `お問い合わせページで聞いてみましょう。ここまでの内容は、書いておきます。${latest.current.destinations.phone ? 'パソコンと同じ画面が開きます。' : ''}`, options: [{ label: 'お問い合わせページを開く', action: { type: 'open-inquiry' }, primary: true }] })
      return
    }
    const { body } = inquiryFrom(latest.current.screenName, latest.current.messages)
    say(
      { from: 'bot', text: 'お問い合わせは、オーナーか管理者から送れます。この文をそのまま渡してください。' },
      { from: 'bot', text: body, copyable: true },
    )
  }, [say])

  const answerWith = useCallback((answer: Answer, others: Answer[]) => {
    const { screen: here, play: move, destinations: to } = latest.current
    const elsewhere = answer.kind === 'question' && leadsElsewhere(answer.item, here, window.location.search) && to.canOpen(answer.item.href) ? { href: answer.item.href, name: answer.item.destination ?? answer.item.feature } : null
    say(...answerMessages(answer, others, elsewhere))
    const risky = answer.kind === 'button' && Boolean(answer.item.warning)
    if (risky) move('trouble', 'trouble')
    else move('proud', 'proud')
  }, [say])

  const welcome = useCallback(async () => {
    const mine = ++turn.current
    setThinking(false)
    setMessages(addMessages([], [{ from: 'bot', text: 'なにかお困りですか？' }]))
    const { screen: here, screenName: name } = latest.current
    try {
      const { rows } = await loadQuestions()
      if (mine !== turn.current) return
      const feature = featureOfScreen(rows, here)
      const common = rows.filter((row) => row.feature === feature).slice(0, 3)
      if (common.length === 0) return
      say({ from: 'bot', caption: `「${name || feature}」でよくある質問`, options: common.map((item) => pickOption({ kind: 'question', item }, [])) })
    } catch {
      if (mine === turn.current) say({ from: 'bot', text: LOAD_FAILED })
    }
  }, [say])

  /** 用意した説明を読み、返事を出すまでの共通の流れ。 */
  const consider = useCallback(async (asked: NewMessage, reply: (buttons: ScreenButtons, library: Awaited<ReturnType<typeof loadQuestions>>) => void) => {
    const mine = ++turn.current
    say(asked)
    setThinking(true)
    latest.current.play('think', 'think', true)
    try {
      const [library, buttons] = await Promise.all([loadQuestions(), loadScreenButtons(latest.current.screen), wait(THINKING_MS)])
      if (mine !== turn.current) return
      reply(buttons, library)
    } catch {
      if (mine !== turn.current) return
      latest.current.play('trouble', 'trouble')
      say({ from: 'bot', text: LOAD_FAILED })
    } finally {
      if (mine === turn.current) setThinking(false)
    }
  }, [say])

  const ask = useCallback((question: string) => consider({ from: 'user', text: question }, (buttons, { rows, finder }) => {
    const reply = selectReply(question, { finder, buttons: buttons.explained, feature: featureOfScreen(rows, latest.current.screen), style: currentStyle(latest.current.screen) })
    if (reply.type === 'answer') answerWith(reply.answer, reply.others)
    else if (reply.type === 'choose') {
      latest.current.play('dodge', 'think')
      say(...chooseMessages(reply.candidates[0].kind === 'button' ? 'どこのボタンですか？' : '近いのは、どれですか？', reply.candidates, noneOfThese(reply.candidates, question)))
    } else {
      latest.current.play('dodge', 'think')
      say(...topicMessages('うまく読み取れませんでした。何の話ですか？', question, []))
    }
  }), [answerWith, consider, contact, say])

  const askAbout = useCallback(({ topic, question, shown }: Extract<ChatAction, { type: 'topic' }>) => consider({ from: 'user', text: topic.label }, (_buttons, { rows, finder }) => {
    const { screen: here, play: move } = latest.current
    const answers = answersAbout(topic, question, { finder, feature: featureOfScreen(rows, here), style: currentStyle(here) }, shown)
    move('dodge', 'think')
    say(...chooseMessages(`「${topic.label}」の中で近いのは、どれですか？`, answers, noneOfThese()))
  }), [consider, say])

  const askPressed = useCallback(({ label, around, opens }: PressedElement) => consider({ from: 'user', text: label ? `「${label}」は何のボタン？` : 'このボタンは何？', report: '画面のボタンの使い方' }, ({ explained, unexplained }) => {
    const match = findPressedButton(explained, label, around, unexplained)
    const found = match.buttons.map((item): Answer => ({ kind: 'button', item }))
    if (found.length === 1 && match.sure) answerWith(found[0], [])
    else if (found.length > 0) {
      latest.current.play('dodge', 'think')
      say(...chooseMessages(match.sure ? 'どこのボタンですか？' : '近いのは、どれですか？', found.slice(0, 4), noneOfThese()))
    } else if (opens && defaultTitleForPath(opens)) {
      latest.current.play('proud', 'proud')
      say({ from: 'bot', text: `「${defaultTitleForPath(opens)}」の画面を開くリンクです。` })
    } else {
      latest.current.play('trouble', 'trouble')
      const known = unexplained.find((button) => button.label === label && hasFixedLabel(button.label))
      say({ from: 'bot', text: 'ごめんなさい。このボタンの説明は、まだ用意できていません。', report: known ? `説明の無かったボタン：${known.label}` : '説明の無かったボタン：（名前を書いてください）' })
      contact()
    }
  }), [answerWith, consider, contact, say])

  const act = useCallback((action: ChatAction, label: string) => {
    const { destinations: to, messages: log, screenName: name, play: move } = latest.current
    turn.current += 1
    switch (action.type) {
      case 'pick':
        say({ from: 'user', text: label })
        answerWith(action.answer, action.others)
        break
      case 'solved':
        say({ from: 'user', text: label }, { from: 'bot', text: 'よかった！' })
        move('solved', 'solved')
        break
      case 'unsolved': {
        say({ from: 'user', text: label })
        const rest = remainingAnswers(action.answer, action.others)
        move('trouble', 'trouble')
        if (rest.length > 0) say(...chooseMessages('では、こちらはどうですか？', rest, noneOfThese()))
        else contact()
        break
      }
      case 'none-of-these':
        say({ from: 'user', text: label })
        if (action.question) say(...topicMessages('何の話ですか？', action.question, action.shown))
        else contact()
        break
      case 'topic':
        void askAbout(action)
        break
      case 'open-inquiry':
        to.openInquiry(inquiryFrom(name, log), (handed) => say({
          from: 'bot',
          text: handed ? 'お問い合わせページに書いておきました。確かめてから送ってください。' : '内容を渡せませんでした。左下のメニューの「お問い合わせ」から開いて、書いてください。',
        }))
        break
      case 'go':
        to.go(action.href)
        break
    }
  }, [answerWith, askAbout, contact, say])

  return { messages, thinking, welcome, ask, askPressed, act }
}
