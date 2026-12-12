'use client'

import { useRef, useState, type ReactNode } from 'react'
import Dialog from './dialog'
import Button from './button'
import Notice from './notice'
import SearchField from './search-field'
import Select from './select'
import DateField from './date-field'
import { Field } from './form-controls'
import { TextField } from './text-field'
import MessageInsertRow, { MessageInsertButton } from './message-insert-row'
import { INTERPOLATION_CATEGORY_LABELS, interpolationBlockedReason } from './interpolation-candidates'
import type { InterpolationCatalog } from './use-interpolation-candidates'
import styles from './interpolation-picker.module.css'

export interface InterpolationPickerProps {
  catalog: InterpolationCatalog
  /** 店・利用先・配布先・権限の変更で開いていた選択も取り消す。 */
  scopeKey: string
  onInsert: (token: string) => void
  count?: ReactNode
  disabled?: boolean
  lockedReason?: string
  canChangeNow?: () => boolean
}

/** 共通の選ぶ口。候補はAPI契約に従い、本文の値やカーソルは呼出し元が持つ。 */
export default function InterpolationPicker({ catalog, scopeKey, onInsert, count, disabled, lockedReason, canChangeNow }: InterpolationPickerProps) {
  scopeKey = `${scopeKey}:${catalog.scopeKey}`
  const changeAllowed = canChangeNow?.() !== false
  const gate = useRef({ scopeKey, disabled, lockedReason, changeAllowed })
  if (gate.current.scopeKey !== scopeKey || gate.current.disabled !== disabled || gate.current.lockedReason !== lockedReason || gate.current.changeAllowed !== changeAllowed) gate.current = { scopeKey, disabled, lockedReason, changeAllowed }
  const [session, setSession] = useState<{ scope: typeof gate.current; query: string; category: string; offset: string; targetDate: string } | null>(null)
  const offset = session?.offset ?? '1'
  const targetDate = session?.targetDate ?? ''
  const validTarget = /^\d{4}-\d{2}-\d{2}$/.test(targetDate) && Number.isFinite(Date.parse(`${targetDate}T00:00:00Z`)) && new Date(`${targetDate}T00:00:00Z`).toISOString().slice(0, 10) === targetDate
  const latest = useRef({ catalog, scopeKey, disabled, lockedReason, canChangeNow })
  latest.current = { catalog, scopeKey, disabled, lockedReason, canChangeNow }
  const allowed = () => !latest.current.disabled && !latest.current.lockedReason && latest.current.canChangeNow?.() !== false
  const open = session?.scope === gate.current && allowed()
  const query = session?.query ?? ''
  const category = session?.category ?? ''
  const candidates = catalog.candidates.filter(item => (!category || item.category === category) &&
    `${item.label} ${INTERPOLATION_CATEGORY_LABELS[item.category]} ${item.source.formId ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <>
    <MessageInsertRow count={count}>
      <MessageInsertButton kind="other" label="項目を選ぶ" disabled={disabled || !changeAllowed} lockedReason={lockedReason} expanded={Boolean(open)}
        onClick={() => { if (allowed()) setSession({ scope: gate.current, query: '', category: '', offset: '1', targetDate: '' }) }} />
    </MessageInsertRow>
    <Dialog dirty={false} open={Boolean(open)} title="差し込む項目を選ぶ" widthPreset="picker" designLayout="stacked-picker" fitViewport
      onCancel={() => setSession(null)} footer={<Button variant="secondary" onClick={() => setSession(null)}>閉じる</Button>}>
      <div className={styles.content}>
        <div className={styles.tools}>
          <SearchField aria-label="差し込む項目を検索" placeholder="項目名で検索" value={query} updateMode="immediate"
            onChange={query => setSession(current => current ? { ...current, query } : null)} onClear={() => setSession(current => current ? { ...current, query: '' } : null)} />
          <Select aria-label="差し込みの種類" value={category} onChange={category => setSession(current => current ? { ...current, category } : null)}
            options={[{ value: '', label: 'すべての種類' }, ...Object.entries(INTERPOLATION_CATEGORY_LABELS).map(([value, label]) => ({ value, label }))]} />
          <Button variant="secondary" size="compact" busy={catalog.state === 'loading'} busyLabel="読み込み中…" onClick={catalog.reload}>読み直す</Button>
        </div>
        {catalog.state === 'ready' && category === 'date' ? <div className={styles.content}>
          {catalog.capabilities.dateOffset ? <div className={styles.tools}>
            <Field label="配信日の何日後"><TextField aria-label="配信日の何日後" type="number" min={0} max={999} step={1} value={offset} onChange={event => setSession(current => current ? { ...current, offset: event.target.value } : null)} /></Field>
            <Button variant="secondary" size="compact" disabled={!/^\d{1,3}$/.test(offset)} disabledReason="0から999までの整数を入れてください。" onClick={() => {
              if (!allowed() || gate.current !== session?.scope || latest.current.catalog.state !== 'ready' || !latest.current.catalog.capabilities.dateOffset || !/^\d{1,3}$/.test(offset)) return
              onInsert(`{{date+${Number(offset)}}}`); setSession(null)
            }}>日付を差し込む</Button>
          </div> : <p className={styles.note}>この利用先では、配信日の何日後という日付は使えません。</p>}
          {catalog.capabilities.daysUntil ? <div className={styles.tools}>
            <Field label="日数を数える目標日"><DateField aria-label="日数を数える目標日" value={targetDate} onChange={targetDate => setSession(current => current ? { ...current, targetDate } : null)} /></Field>
            <Button variant="secondary" size="compact" disabled={!validTarget} disabledReason="目標日を選んでください。" onClick={() => {
              if (!allowed() || gate.current !== session?.scope || latest.current.catalog.state !== 'ready' || !latest.current.catalog.capabilities.daysUntil || !validTarget) return
              onInsert(`{{days_until:${targetDate}}}`); setSession(null)
            }}>日数を差し込む</Button>
          </div> : <p className={styles.note}>この利用先では、目標日までの日数は使えません。</p>}
        </div> : null}
        <p className={styles.note}>文字の差し込みと添付は別の操作です。見本は実際のお客さまの情報ではありません。</p>
        <div aria-live="polite">
          {catalog.state === 'loading' ? <p role="status">候補を読み込んでいます…</p> : null}
          {catalog.state === 'failed' ? <Notice tone="danger">候補を読み込めませんでした。「読み直す」で再試行してください。</Notice> : null}
          {catalog.state === 'idle' ? <p role="status">お店と利用先を選んでください。</p> : null}
          {catalog.state === 'ready' && !candidates.length && !(category === 'date' && !query.trim() && (catalog.capabilities.dateOffset || catalog.capabilities.daysUntil)) ? <p role="status">{query.trim() || category ? '条件に合う項目がありません。検索や種類を変えてください。' : '差し込める項目がありません。'}</p> : null}
        </div>
        {catalog.state === 'ready' ? <ul className={styles.list} aria-label="差し込みの候補">
          {candidates.map(item => {
            const reason = interpolationBlockedReason(item)
            return <li key={item.id} className={styles.item}>
              <div className={styles.details}>
                <span className={styles.name} title={item.label}>{item.label}</span>
                <span className={styles.note}>{INTERPOLATION_CATEGORY_LABELS[item.category]}{item.type === 'attachment' ? '（添付）' : '（文字）'}{item.perRecipient ? '・受け取る人ごとの値' : ''}</span>
                {item.example ? <span className={styles.note}>見本：{item.example}</span> : null}
                {reason ? <span className={styles.note}>{reason}</span> : null}
              </div>
              <Button variant="secondary" size="compact" lockedReason={reason} aria-label={`${item.label}を差し込む`} onClick={() => {
                const current = latest.current
                // 開いてから店・権限・候補が変わった場合は挿入しない。
                if (!allowed() || gate.current !== session?.scope || current.catalog.state !== 'ready') return
                const fresh = current.catalog.candidates.find(candidate => candidate.id === item.id && candidate.token === item.token)
                if (!fresh || interpolationBlockedReason(fresh)) return
                onInsert(fresh.token)
                setSession(null)
              }}>差し込む</Button>
            </li>
          })}
        </ul> : null}
      </div>
    </Dialog>
  </>
}
