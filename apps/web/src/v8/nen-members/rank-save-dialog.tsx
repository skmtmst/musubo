'use client'

/* ランク設定の保存を確かめる窓。後で起こることと、ランクのタグで動くものを、保存の前に伝える。 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Notice from '@/components/shared/notice'
import { formatNumber } from '@/lib/format'
import { isNenRankTagUses, nenRanksApi, type NenRankDraftName, type NenRankTagUse, type NenRankTagUses } from '@/lib/nen-ranks-api'
import styles from './rank-save-dialog.module.css'

type Look = { status: 'loading' } | { status: 'error' } | { status: 'ready'; uses: NenRankTagUses }

const KIND_LABEL: Record<NenRankTagUse['kind'], string> = {
  scenario: 'シナリオ',
  automation: '自動化',
  webhook: '外部連携',
  score: 'スコア',
  mileage: 'マイル',
  conversion: '成果',
}

/** 開いている間だけ置く。開くたびに調べ直し、閉じた後に届いた答えは捨てる。 */
export default function RankSaveDialog({ accountId, ranks, onConfirm, onCancel }: {
  accountId: string
  /** 画面にある各ランクのIDと、入力中の名前。 */
  ranks: NenRankDraftName[]
  onConfirm: () => void
  onCancel: () => void
}) {
  const [look, setLook] = useState<Look>({ status: 'loading' })
  const currentRanks = useRef(ranks)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const turn = ++latest.current
    setLook({ status: 'loading' })
    const next = await nenRanksApi.tagUses(accountId, currentRanks.current)
      .then((res): Look => (res.success && isNenRankTagUses(res.data) ? { status: 'ready', uses: res.data } : { status: 'error' }))
      .catch((): Look => ({ status: 'error' }))
    if (latest.current === turn) setLook(next)
  }, [accountId])

  useEffect(() => {
    void load()
    return () => { latest.current += 1 }
  }, [load])

  const uses = look.status === 'ready' ? look.uses : null
  const rest = uses ? uses.total - uses.items.length : 0

  return (
    <ConfirmDialog
      open
      title="ランク設定を保存しますか？"
      description=""
      confirmLabel="保存する"
      designTop={140}
      size="medium"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className={styles.body}>
        <p className={styles.effects}>
          <span className={styles.sentence}>新しい条件は、ECが次に会員のランクを計算し直した時から反映されます。</span>
          <span className={styles.sentence}>ランクが変わった人は、タグが付け替わります。</span>
          <span className={styles.sentence}>タグをきっかけにしたLINEが届くことがあります。</span>
          <span className={styles.sentence}>予約中の配信や進行中のシナリオ・自動化は、届く人が変わることがあります。</span>
        </p>
        <section className={styles.uses} aria-label="ランクのタグで動くもの">
          <h3>ランクのタグで動くもの</h3>
          {look.status === 'loading' ? <p className={styles.note} role="status">調べています…</p> : null}
          {look.status === 'error' ? (
            <Notice tone="warn" density="compact" action={<Button size="compact" onClick={() => { void load() }}>もう一度調べる</Button>}>
              <span className={styles.sentence}>動くものがあるか、確かめられませんでした。</span>
              <span className={styles.sentence}>保存はできます。</span>
            </Notice>
          ) : null}
          {uses?.total === 0 ? <p className={styles.note}>いまはありません。</p> : null}
          {uses && uses.total > 0 ? (
            <ul>
              {uses.items.map((item, index) => (
                <li key={index}>
                  <span className={styles.kind}>{KIND_LABEL[item.kind]}</span>
                  {item.name === null ? null : <span className={styles.name} title={item.name}>{item.name}</span>}
                </li>
              ))}
              {rest > 0 ? <li className={styles.note}><span className={styles.rest}>{`ほか ${formatNumber(rest)}件`}</span></li> : null}
            </ul>
          ) : null}
        </section>
      </div>
    </ConfirmDialog>
  )
}
