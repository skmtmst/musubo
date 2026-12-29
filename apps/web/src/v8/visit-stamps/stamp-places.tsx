'use client'
import { useEffect, useMemo, useState } from 'react'
import type { VisitStampPinStatus } from '@line-crm/shared'
import Button from '@/components/shared/button'
import StatusBadge from '@/components/shared/status-badge'
import { visitStampsApi } from '@/lib/visit-stamps-api'
import { PinDialog } from './dialogs'
import styles from './visit-stamps.module.css'

type Staff = { id: string; name: string; role: string }

/** 店員の暗証番号。設定済みかだけを読み、番号そのものは出さない。押すと小さい窓で、選んだ店員に固定して決める。 */
export function StampPins({ accountId, staff, canManage, busy, error, onSavePin, pinVersion }: {
  accountId: string | null
  staff: Staff[]
  canManage: boolean
  busy: boolean
  error?: string
  onSavePin: (staffId: string, pin: string) => Promise<boolean>
  /** 暗証番号を保存するたびに増やし、状態を読み直す。 */
  pinVersion: number
}) {
  const [pins, setPins] = useState<VisitStampPinStatus[] | null>(null)
  const [editing, setEditing] = useState<Staff | null>(null)
  useEffect(() => {
    if (!accountId || !canManage) { setPins(null); return }
    let live = true
    /* 形の違う返事（古いサーバーなど）は「確認中」のままにして、画面を落とさない。 */
    void visitStampsApi.pins(accountId).then(res => { if (live) setPins(Array.isArray(res?.data) ? res.data : null) }).catch(() => { if (live) setPins(null) })
    return () => { live = false }
  }, [accountId, canManage, pinVersion])
  const pinStaff = useMemo(() => (editing ? [{ id: editing.id, name: editing.name }] : []), [editing])
  const members = staff.filter(member => member.role !== 'viewer')
  return (
    <div className={styles.dialogBody}>
      {canManage ? (
        <div className={styles.field}>
          <span className={styles.label}>店員の暗証番号</span>
          <span className={styles.subWrap}>特典を使用済みにするとき、店員がお客さまのスマホで打つ4桁の番号です</span>
          <div className={styles.pinList}>
            {members.map(member => {
              const status = pins?.find(pin => pin.staffId === member.id)
              const label = pins === null ? '確認中' : status?.locked ? 'ロック中' : status ? '設定済み' : '未設定'
              return (
                <div key={member.id} className={styles.pinRow}>
                  <span className={styles.name}>{member.name}</span>
                  <StatusBadge size="compact" tone={status && !status.locked ? 'success' : status?.locked ? 'warning' : 'neutral'}>{label}</StatusBadge>
                  <Button size="compact" disabled={!accountId || busy} onClick={() => setEditing(member)}>{status ? '変更する' : '設定する'}</Button>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
      <PinDialog open={editing !== null} staff={pinStaff} busy={busy} error={editing ? error : undefined} onClose={() => setEditing(null)}
        onSave={(id, pin) => void onSavePin(id, pin).then(saved => { if (saved) setEditing(null) })} />
    </div>
  )
}
