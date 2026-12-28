'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'
import { withHonorific } from '@line-crm/shared'
import type { ActionMenuItem } from '@/components/shared/action-menu'
import Button from '@/components/shared/button'
import Dialog from '@/components/shared/dialog'
import FriendPickerField from '@/components/shared/friend-picker-field'
import Notice from '@/components/shared/notice'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { api } from '@/lib/api'

type Person = { id: string; name: string }
type Loaded = { accountId: string; revision: number; registered: { id: string; displayName: string }[]; linked: Record<string, string>; chosen: Record<string, string> }

/**
 * ユーザー管理の「…」で、その人をテスト送信先にする・外す。
 * LINE 連携で分かる人は1回で変わる。分からない人は、友だちから選んでもらう。
 * 一度選んだ人も、選び間違いを直せるように、選んだ人を入れた窓をもう一度見せる。
 */
export function useTestRecipient({ accountId, enabled, me, guide }: { accountId: string | null; enabled: boolean; me: Person | null; guide: boolean }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [picking, setPicking] = useState<Person | null>(null)
  const [friendId, setFriendId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const saveErrors = useSaveFormErrors()
  const lock = useRef(false)
  const current = useRef(accountId)
  current.current = accountId

  const load = useCallback(async (): Promise<Loaded | null> => {
    if (!accountId || !enabled) return null
    const [recipients, users] = await Promise.all([api.accountSettings.getTestRecipients(accountId), api.accountSettings.getTestRecipientLoginUsers(accountId)])
    if (!recipients.success || !users.success || current.current !== accountId) return null
    const next = {
      accountId,
      revision: recipients.confirmationRevision,
      registered: recipients.data,
      linked: Object.fromEntries(users.data.flatMap((user) => user.staffId && user.sameAccount ? [[user.staffId, user.id]] : [])),
      chosen: recipients.staffFriends ?? {},
    }
    setLoaded(next)
    return next
  }, [accountId, enabled])
  useEffect(() => { setLoaded(null); setPicking(null); void load().catch(() => {}) }, [load])

  const ready = loaded?.accountId === accountId ? loaded : null
  const friendOf = (from: Loaded | null, staffId: string) => from?.linked[staffId] ?? from?.chosen[staffId]
  const isOn = (staffId: string) => Boolean(ready?.registered.some((person) => person.id === friendOf(ready, staffId)))
  /** ユーザーと結び付いていない登録。案内から来た時だけ出し、ここから外せるようにする。 */
  const unknown = ready ? ready.registered.filter((person) => ![...Object.values(ready.linked), ...Object.values(ready.chosen)].includes(person.id)) : []

  const save = async (person: Person, on: boolean, chosen?: string): Promise<void> => {
    if (!accountId || lock.current) return
    lock.current = true; setBusy(true); setError('')
    try {
      // 直前の登録を読み直してから、この人の分だけを変える。
      const latest = await load()
      if (!latest) throw new Error('not loaded')
      const friend = chosen ?? friendOf(latest, person.id)
      if (!friend) { setPicking(person); return }
      const before = latest.registered.map((item) => item.id)
      const ids = on ? [...new Set([...before, friend])] : before.filter((id) => id !== friend)
      const result = await api.accountSettings.updateTestRecipients(accountId, ids, on ? { staffId: person.id, friendId: friend } : undefined, latest.revision)
      if (!result.success) throw new Error('not saved')
      await load()
      setPicking(null)
      notifyToast(on ? `${withHonorific(person.name)}をテスト送信先にしました。` : `${withHonorific(person.name)}をテスト送信先から外しました。`, { tone: 'success' })
    } catch (cause) {
      const fieldFailure = saveErrors.capture(cause)
      const message = japaneseDetailOf(cause) || 'テスト送信先を変えられませんでした。通信を確認して、もう一度お試しください。'
      if (chosen && on) { if (!fieldFailure) setError(message) }
      else notifyToast(message, { tone: 'error' })
    } finally { lock.current = false; setBusy(false) }
  }
  const open = (person: Person) => {
    setFriendId(ready?.chosen[person.id] ?? ''); setError('')
    if (ready?.linked[person.id]) void save(person, true)
    else setPicking(person)
  }

  const menuItem = (person: Person, close: () => void): ActionMenuItem[] => !enabled || !accountId ? [] : [{
    id: 'test-recipient', group: 'manage', icon: <Send size={16} aria-hidden />, label: isOn(person.id) ? 'テスト送信先から外す' : 'テスト送信先にする',
    disabled: !ready || busy, disabledReason: ready ? undefined : '登録の状態を読み込んでいます',
    onSelect: () => { close(); if (isOn(person.id)) void save(person, false); else open(person) },
  }]
  const empty = ready !== null && ready.registered.length === 0
  const unknownNotice = guide && unknown.length ? <Notice tone="info">ユーザーと結び付いていない登録があります。<span className="mt-2 flex flex-wrap gap-2">{unknown.map((person) => <Button key={person.id} size="compact" disabled={busy} onClick={() => void save({ id: '', name: person.displayName }, false, person.id)}>{`${withHonorific(person.displayName)}を外す`}</Button>)}</span></Notice> : null
  const mine = !enabled || !ready || !me || !(guide || empty) ? null : isOn(me.id)
    ? <Notice tone="success">自分をテスト送信先に登録しています。配信のテストを、自分のLINEで受け取れます。</Notice>
    : <Notice tone="info" action={<Button size="compact" disabled={busy} onClick={() => open(me)}>自分を登録する</Button>}>{empty ? 'テスト送信先がまだ登録されていません。' : ''}自分を登録すると、配信のテストを自分のLINEで受け取れます。ほかの人は、名前の右の「…」から登録できます。</Notice>
  const notice = mine || unknownNotice ? <>{mine}{unknownNotice}</> : null
  const dialog = <SaveErrorScope errors={saveErrors}><Dialog open={picking !== null} title={picking ? `${withHonorific(picking.name)}のLINEを選ぶ` : ''} description="このLINEアカウントの友だちから、本人のLINEを選んでください。選んだ人に、配信のテストが届きます。" titleIcon={<Send size={20} />}
    confirmLabel="テスト送信先にする" busy={busy} error={error || undefined} confirmDisabled={!friendId} confirmDisabledReason="友だちを選んでください"
    onConfirm={() => { if (picking && friendId) return save(picking, true, friendId) }} onCancel={() => { if (!busy) setPicking(null) }}>
    <div className="w-full space-y-3"><SaveErrorField names={['staffFriend', 'friendIds']}><FriendPickerField accountId={accountId} label="本人のLINE" value={friendId} names={Object.fromEntries((ready?.registered ?? []).map((item) => [item.id, item.displayName]))} onChange={setFriendId} disabled={busy} /></SaveErrorField>
      <p className="text-xs text-ink-faint">見つからない時は、先にこのLINEアカウントを友だち追加してもらってください。</p></div>
  </Dialog></SaveErrorScope>
  return { menuItem, notice, dialog }
}
