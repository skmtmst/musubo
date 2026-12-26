'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AI_SCREENS } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import { useAccount } from '@/contexts/account-context'
import { aiInputApi } from './api'
import { AI_INPUT_RECIPES } from './recipes'
import { runAiInput } from './runner'
import styles from './open.module.css'

/** 毎回新しい下書きの住所で開く画面。 */
const pathOf = (screen: string, path: string) => screen === 'form' ? `${path}?new=${crypto.randomUUID()}&tab=basic` : path

/** AI が渡したリンクの受け口。店を切り替えて、欄を入れる画面へすぐ移る。 */
export default function AiInputOpen() {
  const router = useRouter()
  const { setSelectedAccountId } = useAccount()
  const [closed, setClosed] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    const id = window.location.hash.slice(1)
    void aiInputApi.open(id).then((input) => {
      const screen = AI_SCREENS.find((item) => item.key === input.screen)
      const recipe = AI_INPUT_RECIPES[input.screen]
      if (!screen || !recipe) { setClosed(true); return }
      setSelectedAccountId(input.accountId)
      const values = input.allowed ? input.items[input.next] : undefined
      if (input.allowed && values) {
        runAiInput({ id, accountId: input.accountId, index: input.next, total: input.items.length, values, recipe, openNext: () => router.push(`/ai-input#${id}`) })
      }
      router.replace(pathOf(screen.key, screen.path))
    }).catch(() => setClosed(true))
  }, [router, setSelectedAccountId])

  return (
    <main className={styles.page} aria-label="AI の入力を開く">
      {closed ? null : <ListState kind="loading" />}
      <Dialog open={closed} title="この入力は開けません" footerAlign="center" footer={<DialogActions><Button onClick={() => router.replace('/')}>閉じる</Button></DialogActions>} onCancel={() => router.replace('/')}>
        <p className={styles.text}>時間がたったか、もう保存した入力です。AI にもう一度頼んでください。</p>
      </Dialog>
    </main>
  )
}
