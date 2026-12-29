'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api'

/** 1回に試し送りできる人数。サーバーの上限と同じ。 */
export const TEST_SEND_MAX = 5

export type TestPerson = { id: string; displayName: string; pictureUrl: string | null; self: boolean }
export type TestPeople = {
  state: 'idle' | 'loading' | 'ready' | 'error'
  people: TestPerson[]
  chosen: string[]
  /** 登録してあるが、ブロックしていて届かない人の名前。 */
  unreachable: string[]
  toggle: (id: string) => void
  reload: () => void
  /** ユーザー管理でテスト送信先を変えられる人か。 */
  canRegister: boolean
}

/**
 * 試し送りの相手を読み、最初は自分だけを選ぶ。
 * 自分が分からない時は誰も選ばず、選んでもらう（ほかの人へ黙って届けない）。
 */
export function useTestPeople(accountId: string | null, open: boolean): TestPeople {
  const [state, setState] = useState<TestPeople['state']>('idle')
  const [people, setPeople] = useState<TestPerson[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [unreachable, setUnreachable] = useState<string[]>([])
  const [canRegister, setCanRegister] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open || !accountId) return
    let live = true
    setState('loading'); setPeople([]); setChosen([]); setUnreachable([])
    api.accountSettings.getTestRecipients(accountId).then((res) => {
      if (!live) return
      if (!res.success || !Array.isArray(res.data)) { setState('error'); return }
      setCanRegister(res.staffFriends !== undefined)
      setUnreachable((res.unreachable ?? []).map((person) => person.displayName))
      const selfId = res.self?.id ?? null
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

  const toggle = useCallback((id: string) => setChosen((now) => now.includes(id) ? now.filter((value) => value !== id) : now.length < TEST_SEND_MAX ? [...now, id] : now), [])
  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  return { state, people, chosen, unreachable, toggle, reload, canRegister }
}
