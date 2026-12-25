'use client'

import { Image as ImageIcon, LayoutGrid, MapPin, Play, Smile, Volume2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { BroadcastBubble, BroadcastMessageButton, TemplateQuestion } from '@/lib/api'
import { readTemplateText } from '@/lib/template-message-text'
import LinePreview, {
  LinePreviewButtons,
  LinePreviewCarousel,
  LinePreviewFlex,
  LinePreviewMessage,
  LinePreviewSampleNote,
} from './line-preview'
import type { InsertTokenNames } from './insert-tokens'
import LinePreviewCoupon from './line-preview-coupon'
import MusuboMark from './musubo-mark'
import { fillPreviewSample, previewSampleNote, type PreviewSampleKind } from './preview-sample'
import styles from './message-phone-preview.module.css'

export interface MessagePhonePreviewProps {
  messageType: string
  messageContent: string
  messageBubbles?: BroadcastBubble[] | null
  question?: TemplateQuestion | null
  buttons?: BroadcastMessageButton[] | null
  accountName?: string | null
  caption?: string | null
  time?: string
  compact?: boolean
  title?: string | null
  note?: string
  emptyText?: string
  tokenNames?: InsertTokenNames
}

const SAFE_URL = /^https:\/\//i

function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return SAFE_URL.test(trimmed) ? trimmed : null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function parseJson(content: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(content) }
  } catch {
    return { ok: false }
  }
}

function PhotoBubble({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed) {
    return (
      <span className={styles.mediaCard}>
        <ImageIcon size={20} aria-hidden="true" />
        <span>写真</span>
      </span>
    )
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- 外部URLの画像見本を表示する
    <img
      src={src}
      alt={alt}
      width={186}
      height={186}
      className={styles.photo}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  )
}

function carouselColumnsOf(parsed: unknown): Array<{ title: string; text: string; imageUrl: string | null; actions: string[] }> | null {
  const obj = asRecord(parsed)
  const rawColumns = Array.isArray(parsed) ? parsed : obj?.columns
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) return null
  const columns: Array<{ title: string; text: string; imageUrl: string | null; actions: string[] }> = []
  for (const item of rawColumns) {
    const col = asRecord(item)
    if (!col) return null
    const actions = Array.isArray(col.actions)
      ? col.actions
          .map((action) => {
            const rec = asRecord(action)
            return typeof rec?.label === 'string' ? rec.label : ''
          })
          .filter(Boolean)
      : []
    columns.push({
      title: typeof col.title === 'string' ? col.title : '',
      text: typeof col.text === 'string' ? col.text : '',
      imageUrl: safeUrl(col.thumbnailImageUrl ?? col.imageUrl),
      actions,
    })
  }
  return columns
}

function renderQuestion(question: TemplateQuestion, accountName: string, avatar: ReactNode, time: string, tokenNames?: InsertTokenNames): ReactNode {
  const kinds = new Set<PreviewSampleKind>()
  const sample = (value: string) => {
    const result = fillPreviewSample(value, tokenNames)
    result.kinds.forEach((kind) => kinds.add(kind))
    return result.text
  }
  const intro = question.intro?.trim() ? sample(question.intro.trim()) : ''
  const text = question.text?.trim() ? sample(question.text.trim()) : '質問文が未設定です'
  const choices = Array.isArray(question.choices) ? question.choices : []
  const note = previewSampleNote([...kinds])
  return (
    <>
      <LinePreviewMessage accountName={accountName} avatar={avatar} time={time} bare>
        <div className={styles.questionCard}>
          <div className={styles.questionBody}>
            {intro ? <p className={styles.questionIntro}>{intro}</p> : null}
            <p className={styles.questionText}>{text}</p>
          </div>
          {choices.map((choice, index) => (
            <p key={index} className={styles.questionChoice}>
              {choice.label?.trim() ? sample(choice.label.trim()) : `選択肢${index + 1}`}
            </p>
          ))}
        </div>
      </LinePreviewMessage>
      {note ? <LinePreviewSampleNote>{note}</LinePreviewSampleNote> : null}
    </>
  )
}

function renderSingleMessage({
  messageType,
  messageContent,
  accountName,
  avatar,
  time,
  emptyText,
  tokenNames,
}: {
  messageType: string
  messageContent: string
  accountName: string
  avatar: ReactNode
  time: string
  emptyText: string
  tokenNames?: InsertTokenNames
}): { empty?: string; body?: ReactNode } {
  const trimmed = typeof messageContent === 'string' ? messageContent.trim() : ''
  if (!trimmed) return { empty: emptyText }

  if (messageType === 'text') {
    const text = readTemplateText(messageContent)
    if (!text.trim()) return { empty: emptyText }
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time} tokenNames={tokenNames}>
          {text}
        </LinePreviewMessage>
      ),
    }
  }

  if (messageType === 'flex') {
    const parsed = parseJson(trimmed)
    if (!parsed.ok || !asRecord(parsed.value)) {
      return { empty: 'カードの内容を確認できません' }
    }
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time} bare>
          <LinePreviewFlex maxWidth={210} content={trimmed} tokenNames={tokenNames} />
        </LinePreviewMessage>
      ),
    }
  }

  if (messageType === 'image') {
    const parsed = parseJson(trimmed)
    const obj = parsed.ok ? asRecord(parsed.value) : null
    const src = safeUrl(obj?.previewImageUrl) ?? safeUrl(obj?.originalContentUrl) ?? safeUrl(obj?.imageUrl) ?? safeUrl(trimmed)
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time} bare>
          <PhotoBubble key={src ?? 'empty'} src={src} alt="送る写真" />
        </LinePreviewMessage>
      ),
    }
  }

  const parsed = parseJson(trimmed)
  if (!parsed.ok) {
    return { empty: '見え方を表示できません' }
  }
  const obj = asRecord(parsed.value)

  if (messageType === 'carousel') {
    const columns = carouselColumnsOf(parsed.value)
    if (!columns) return { empty: 'カルーセルの内容を確認できません' }
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time} bare>
          <LinePreviewCarousel columns={columns} time={time} tokenNames={tokenNames} />
        </LinePreviewMessage>
      ),
    }
  }

  if (messageType === 'imagemap' || messageType === 'rich_message' || messageType === 'rich_video' || messageType === 'video') {
    const isVideo = messageType === 'video' || messageType === 'rich_video' || Boolean(obj?.video)
    const rawTitle = typeof obj?.altText === 'string' && obj.altText.trim()
      ? fillPreviewSample(obj.altText.trim(), tokenNames).text
      : isVideo
        ? 'リッチビデオ'
        : 'リッチメッセージ'
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time} bare>
          <span className={isVideo ? `${styles.mediaCard} ${styles.mediaCardDark}` : styles.mediaCard}>
            {isVideo ? <Play size={22} aria-hidden="true" /> : <LayoutGrid size={20} aria-hidden="true" />}
            <span className={styles.mediaTitle} title={rawTitle}>{rawTitle}</span>
          </span>
        </LinePreviewMessage>
      ),
    }
  }

  if (messageType === 'coupon' && obj) return { body: <LinePreviewCoupon payload={obj} name={typeof obj.assetName === 'string' ? obj.assetName : ''} accountName={accountName} time={time} tokenNames={tokenNames} /> }

  if (messageType === 'sticker') {
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time}>
          <span className={styles.noteBubble}>
            <Smile size={16} aria-hidden="true" />
            <span>スタンプ</span>
          </span>
        </LinePreviewMessage>
      ),
    }
  }

  if (messageType === 'location') {
    const title = typeof obj?.title === 'string' && obj.title.trim() ? obj.title.trim() : '位置情報'
    const address = typeof obj?.address === 'string' && obj.address.trim() ? obj.address.trim() : ''
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time}>
          <span className={styles.noteBubble}>
            <MapPin size={16} aria-hidden="true" />
            <span>{address ? `${title}\n${address}` : title}</span>
          </span>
        </LinePreviewMessage>
      ),
    }
  }

  if (messageType === 'audio') {
    const ms = Number(obj?.duration)
    const label = Number.isFinite(ms) && ms > 0 ? `音声（${Math.round(ms / 1000)}秒）` : '音声メッセージ'
    return {
      body: (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time}>
          <span className={styles.noteBubble}>
            <Volume2 size={16} aria-hidden="true" />
            <span>{label}</span>
          </span>
        </LinePreviewMessage>
      ),
    }
  }

  return { empty: 'この種類の見え方は確認できません' }
}

function renderBubble(bubble: BroadcastBubble, accountName: string, avatar: ReactNode, time: string, emptyText: string, tokenNames?: InsertTokenNames): ReactNode {
  const content = asRecord(bubble.content) ?? {}
  if (bubble.type === 'text') {
    const text = typeof content.text === 'string' ? content.text : ''
    return (
      <LinePreviewMessage key={bubble.id} accountName={accountName} avatar={avatar} time={time} tokenNames={tokenNames}>
        {text.trim() ? text : '（本文がまだありません）'}
      </LinePreviewMessage>
    )
  }
  if (bubble.type === 'image') {
    const src = safeUrl(content.previewImageUrl) ?? safeUrl(content.originalContentUrl) ?? safeUrl(content.imageUrl)
    return (
      <LinePreviewMessage key={bubble.id} accountName={accountName} avatar={avatar} time={time} bare>
        <PhotoBubble key={src ?? 'empty'} src={src} alt="送る写真" />
      </LinePreviewMessage>
    )
  }
  if (bubble.type === 'flex') {
    const flexJson = typeof content.flexJson === 'string' ? content.flexJson : JSON.stringify(content)
    return (
      <LinePreviewMessage key={bubble.id} accountName={accountName} avatar={avatar} time={time} bare>
        <LinePreviewFlex maxWidth={210} content={flexJson} tokenNames={tokenNames} />
      </LinePreviewMessage>
    )
  }
  if (bubble.type === 'carousel' || bubble.type === 'card_message') {
    const columns = carouselColumnsOf(content.cards ?? content.columns)
    if (columns) {
      return (
        <LinePreviewMessage key={bubble.id} accountName={accountName} avatar={avatar} time={time} bare>
          <LinePreviewCarousel columns={columns} time={time} tokenNames={tokenNames} />
        </LinePreviewMessage>
      )
    }
    const label = typeof content.templateName === 'string' && content.templateName.trim()
      ? content.templateName.trim()
      : typeof content.assetName === 'string' && content.assetName.trim()
        ? content.assetName.trim()
        : 'カルーセル'
    return (
      <LinePreviewMessage key={bubble.id} accountName={accountName} avatar={avatar} time={time} bare>
        <span className={styles.mediaCard}>
          <LayoutGrid size={20} aria-hidden="true" />
          <span className={styles.mediaTitle} title={label}>{label}</span>
        </span>
      </LinePreviewMessage>
    )
  }
  const single = renderSingleMessage({
    messageType: bubble.type,
    messageContent: JSON.stringify(content),
    accountName,
    avatar,
    time,
    emptyText,
    tokenNames,
  })
  return (
    <div key={bubble.id}>
      {single.body ?? (
        <LinePreviewMessage accountName={accountName} avatar={avatar} time={time}>
          {single.empty ?? 'メッセージ'}
        </LinePreviewMessage>
      )}
    </div>
  )
}

/**
 * 一覧の右パネル等で使う、実物スマホ枠の LINE メッセージプレビュー。
 * 差し込みは見本の値に置き換え、狭い幅では比率を保って縮小する。
 */
export default function MessagePhonePreview({
  messageType,
  messageContent,
  messageBubbles,
  question,
  buttons,
  accountName,
  caption = '今日',
  time = '10:00',
  compact = true,
  title = null,
  note,
  emptyText = '本文がまだありません',
  tokenNames,
}: MessagePhonePreviewProps) {
  const trimmedAccount = accountName?.trim() ?? ''
  const previewName = trimmedAccount || '公式アカウント'
  const avatar: ReactNode = trimmedAccount ? trimmedAccount.charAt(0) : <MusuboMark />
  const buttonList = buttons?.filter((button) => Boolean(button?.label)) ?? []

  let empty: string | false = false
  let body: ReactNode = null

  if (question) {
    body = renderQuestion(question, previewName, avatar, time, tokenNames)
  } else if (messageBubbles && messageBubbles.length > 0) {
    body = (
      <>
        {messageBubbles.map((bubble) => renderBubble(bubble, previewName, avatar, time, emptyText, tokenNames))}
        {buttonList.length > 0 ? <LinePreviewButtons buttons={buttonList} time={time} tokenNames={tokenNames} /> : null}
      </>
    )
  } else {
    const single = renderSingleMessage({
      messageType,
      messageContent,
      accountName: previewName,
      avatar,
      time,
      emptyText,
      tokenNames,
    })
    if (single.empty) {
      empty = single.empty
    } else {
      body = (
        <>
          {single.body}
          {buttonList.length > 0 ? <LinePreviewButtons buttons={buttonList} time={time} tokenNames={tokenNames} /> : null}
        </>
      )
    }
  }

  return (
    <div className={styles.root} data-message-phone-preview="">
      <LinePreview
        title={title}
        accountName={previewName}
        caption={caption === null ? undefined : caption}
        note={note}
        scaleToFit={compact}
        compact={compact}
        empty={empty}
      >
        {body}
      </LinePreview>
    </div>
  )
}
