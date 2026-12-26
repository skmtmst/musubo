import { useEffect, useRef } from 'react'

/** 問い合わせページへ渡す、書きかけの内容。 */
export interface InquiryDraft {
  subject: string
  body: string
}

const STORAGE_KEY = 'musubot-inquiry-draft'
const STAGED_EVENT = 'musubot:inquiry-staged'

/**
 * 問い合わせページへ内容を渡す。質問の文が住所やブラウザの履歴に残らないよう、URL には入れない。
 * 保存できないブラウザでは false（呼び出し側は、文を写してもらう案内に切り替える）。
 */
export function stageInquiry(draft: InquiryDraft): boolean {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft))
  } catch {
    return false
  }
  window.dispatchEvent(new Event(STAGED_EVENT))
  return true
}

/** 1度だけ取り出す。読み直しや次の問い合わせに残さない。 */
export function takeInquiry(): InquiryDraft | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    window.sessionStorage.removeItem(STORAGE_KEY)
    const draft = JSON.parse(raw) as Partial<InquiryDraft>
    return typeof draft.subject === 'string' && typeof draft.body === 'string' ? { subject: draft.subject, body: draft.body } : null
  } catch {
    return null
  }
}

/** 問い合わせページ側の受け取り口。開いた時と、開いたまま新しく渡された時に呼ぶ。 */
export function useInquiryDraft(onDraft: (draft: InquiryDraft) => void): void {
  const receiver = useRef(onDraft)
  useEffect(() => { receiver.current = onDraft })
  useEffect(() => {
    const receive = () => {
      const draft = takeInquiry()
      if (draft) receiver.current(draft)
    }
    receive()
    window.addEventListener(STAGED_EVENT, receive)
    return () => window.removeEventListener(STAGED_EVENT, receive)
  }, [])
}
