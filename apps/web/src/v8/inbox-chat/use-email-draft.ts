import { useCallback, useState } from 'react'

const drafts = new Map<string, string>()
/** 会話を行き来しても書きかけを残す。画面を読み直すと消える（メールの文を端末に残さない）。 */
export function useUnsavedDraft(scope: string): [string, (text: string) => void] {
  const [, refresh] = useState(0)
  const set = useCallback((text: string) => {
    if (text) drafts.set(scope, text)
    else drafts.delete(scope)
    refresh((count) => count + 1)
  }, [scope])
  return [drafts.get(scope) ?? '', set]
}
