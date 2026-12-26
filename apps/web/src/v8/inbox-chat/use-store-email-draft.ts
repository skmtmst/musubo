import { useCallback, useSyncExternalStore } from 'react'

/** 1つの会話の返信。requestId は同じ文を押し直した時に1通だけ送るための印。 */
export interface StoreEmailDraft { text: string; sending: boolean; error: string; attempt: { text: string; requestId: string } | null }
const EMPTY: StoreEmailDraft = { text: '', sending: false, error: '', attempt: null }
const drafts = new Map<string, StoreEmailDraft>()
const listeners = new Set<() => void>()

/**
 * 書きかけ・送信中・印を会話ごとに持つ。ほかの会話へ移って戻っても、同じ返信を2通送らない。
 * 画面を読み直すと消える（メールの文を端末に残さない）。
 */
export function useStoreEmailDraft(scope: string): [StoreEmailDraft, (change: Partial<StoreEmailDraft>) => void] {
  const draft = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => drafts.get(scope) ?? EMPTY,
    () => EMPTY,
  )
  const change = useCallback((next: Partial<StoreEmailDraft>) => {
    drafts.set(scope, { ...(drafts.get(scope) ?? EMPTY), ...next })
    listeners.forEach((listener) => listener())
  }, [scope])
  return [draft, change]
}
