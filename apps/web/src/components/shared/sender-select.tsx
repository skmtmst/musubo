'use client'

import EntitySelect from '@/components/shared/entity-select'

/*
 * 送り手の選び口（板 OmYbb「送り手を選ぶ」・G8）。
 * 「店の名前（送り手なし）」を空の値として先頭に置き、その下に使える送り手を並べる。
 * 選んだ送り手はお客さまの LINE で、メッセージの上に出る名前と顔になる。口は lineSenderApi（Codex・GAP1）。
 * 読めなかったときは選び口を出さず、いつもの店の名前で送る（取得失敗を「送り手なし」として黙って扱わない）。
 */
import { useEffect, useRef } from 'react'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import type { LineSender } from '@line-crm/shared'
import { lineSenderApi } from '@/lib/api/helpers/gap1'
import styles from './sender-select.module.css'
import Notice from './notice'

export default function SenderSelect({ accountId, value, onChange, disabled, preservedSender, onResolved, unavailableNote, layout = 'composer', heading }: {
  accountId: string | null
  /** 選んだ送り手の ID。空は「店の名前（送り手なし）」。 */
  value: string
  onChange: (senderId: string) => void
  unavailableNote?:string
  layout?: 'composer' | 'field'
  /** 欄の上の見出し。選び口を出さない時は、見出しだけを残さない。 */
  heading?: string
  preservedSender?: {id:string;name:string;iconUrl?:string} | null
  onResolved?: (sender:{name:string;iconUrl?:string}|null)=>void
  disabled?: boolean
}) {
  const { value: senders, setValue: setSenders } = useListSnapshot<LineSender[] | null>(accountId ?? '', null)
  const { value: failed, setValue: setFailed } = useListSnapshot(accountId ?? '', false)
  const latest = useRef({ value, onChange, preservedSender, onResolved }); latest.current = { value, onChange, preservedSender, onResolved }
  useEffect(() => {
    let alive = true
    setSenders(null)
    if (!accountId) return
    void lineSenderApi.list(accountId)
      .then((res) => { if (!alive) return; setFailed(!res.success); const rows = res.success ? res.data.filter(row => row.status === 'active') : []; setSenders(rows); if (latest.current.value && !rows.some(row => row.id === latest.current.value) && latest.current.preservedSender?.id!==latest.current.value) latest.current.onChange('') })
      .catch(() => { if (alive) { setFailed(true); setSenders([]); if (latest.current.value && latest.current.preservedSender?.id!==latest.current.value) latest.current.onChange('') } })
    return () => { alive = false }
  }, [accountId, setSenders, setFailed])
  useEffect(()=>{
    const sender=preservedSender?.id===value?preservedSender:senders?.find(row=>row.id===value)??null
    latest.current.onResolved?.(sender?{name:sender.name,...(sender.iconUrl?{iconUrl:sender.iconUrl}:{})}:null)
  },[senders,value,preservedSender?.id,preservedSender?.name,preservedSender?.iconUrl])
  // 送り手を 1 人も登録していない店には、選ぶ欄も表示する名前の行も出さない（足すのはアカウントの詳細）。
  // 読み込み失敗・保存した送り手の知らせは、送り手が 0 人でも出す。
  if (!senders) return null
  if (!failed && senders.length === 0 && !preservedSender) return null
  const name = value ? (preservedSender?.id===value?preservedSender.name:senders.find(sender => sender.id === value)?.name) ?? '送り手を選び直してください' : '店の名前'
  return (
    <div className={styles.root} data-layout={layout}>{heading ? <h4 className="text-sm font-bold text-ink">{heading}</h4> : null}{senders.length > 0 || preservedSender ? <EntitySelect
      size="full"
      aria-label="送り手を選ぶ"
      value={value}
      disabled={disabled}
      onChange={onChange}
      options={[
        { value: '', label: '店の名前' },
        ...(preservedSender&&!senders.some(row=>row.id===preservedSender.id)?[{value:preservedSender.id,label:`${preservedSender.name}（保存した送り手）`}]:[]),
        ...senders.map((sender) => ({ value: sender.id, label: preservedSender?.id===sender.id?`${preservedSender.name}（保存した送り手）`:sender.visibility === 'owner_only' ? `${sender.name}（自分の送り手）` : sender.name })),
      ]}
    /> : null}<p className={styles.name}>お客さまに表示する名前：<output aria-label="お客さまに表示する送り手">{name}</output></p>{!failed&&unavailableNote&&preservedSender?.id===value&&!senders.some(sender=>sender.id===value)?<Notice tone="warn" message={unavailableNote}/>:null}{failed ? <Notice tone="warn" message={preservedSender?"送り手の一覧を読み込めませんでした。保存した送り手で送ります。":"送り手を読み込めませんでした。店の名前で送信します。"} /> : null}</div>
  )
}
