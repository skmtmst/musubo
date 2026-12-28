'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api'

export type TestPerson = { id: string; displayName: string; pictureUrl: string | null; self: boolean }
export type TestPeople = {
  state: 'idle' | 'loading' | 'ready' | 'error'
  people: TestPerson[]
  chosen: string[]
  toggle: (id: string) => void
  reload: () => void
  /** 送れた後に呼ぶ。1人だけ選んでいたら、次から「自分」として先に選ぶ。 */
  remember: () => void
}

const rememberKey = (accountId: string, staffId: string) => `musubo.test-self.${accountId}.${staffId}`
function remembered(key: string | null) {
  try { return key ? window.localStorage.getItem(key) : null } catch { return null }
}

/**
 * 試し送りの相手を読み、最初は自分だけを選ぶ。
 * 自分が分からない時は誰も選ばず、選んでもらう（ほかの人へ黙って届けない）。
 */
export function useTestPeople(accountId: string | null, open: boolean): TestPeople {
  const [key, setKey] = useState<string | null>(null)
  const [state, setState] = useState<TestPeople['state']>('idle')
  const [people, setPeople] = useState<TestPerson[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open || !accountId) return
    let live = true
    setState('loading'); setPeople([]); setChosen([])
    api.accountSettings.getTestRecipients(accountId).then((res) => {
      if (!live) return
      if (!res.success || !Array.isArray(res.data)) { setState('error'); return }
      // 同じパソコンを何人かで使っても混ざらないよう、操作している人ごとに覚える。
      const nextKey = res.operatorId ? rememberKey(accountId, res.operatorId) : null
      setKey(nextKey)
      const known = remembered(nextKey)
      const selfId = res.self?.id ?? (res.data.some((person) => person.id === known) ? known : null)
      const mine = res.data.find((person) => person.id === selfId) ?? (res.self ? { ...res.self, displayName: res.self.displayName ?? '自分' } : null)
      setPeople([
        ...(mine ? [{ ...mine, self: true }] : []),
        ...res.data.filter((person) => person.id !== selfId).map((person) => ({ ...person, self: false })),
      ])
      setChosen(mine ? [mine.id] : [])
      setState('ready')
    }).catch(() => { if (live) setState('error') })
    return () => { live = false }
  }, [open, accountId, attempt])

  const toggle = useCallback((id: string) => setChosen((now) => now.includes(id) ? now.filter((value) => value !== id) : [...now, id]), [])
  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const remember = useCallback(() => {
    if (!key || chosen.length !== 1 || people.some((person) => person.self)) return
    try { window.localStorage.setItem(key, chosen[0]) } catch { /* 覚えられなくても送信には影響しない */ }
  }, [key, chosen, people])
  return { state, people, chosen, toggle, reload, remember }
}
