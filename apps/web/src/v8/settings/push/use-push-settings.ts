'use client'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { operatorPushApi } from '@/lib/api/helpers/gap2'
import { ApiError } from '@/lib/api'
import { isSaveConflict } from '@/components/shared/save-conflict'
import type { FormRequirement } from '@/lib/form-requirement'
import { useStaffIdentity, effectiveStaffRole, loadStaffIdentity } from '@/lib/staff-role'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { readPermissionSessionSnapshot, SESSION_SNAPSHOT_CHANGED } from '@/lib/session-snapshot'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { browserAvailability, currentDevice, registerDevice, releaseBrowserDevice, rememberDevice, type Availability } from './browser'

export const quietTimeRequirement: FormRequirement = { required: true, check: value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : '時刻を入力してください。' }

type State = Awaited<ReturnType<typeof operatorPushApi.get>>['data']
type Preferences = Parameters<typeof operatorPushApi.savePreferences>[0]
const subscribeSession = (listener: () => void) => {
  window.addEventListener(SESSION_SNAPSHOT_CHANGED, listener)
  return () => window.removeEventListener(SESSION_SNAPSHOT_CHANGED, listener)
}
function draftFrom(state: State): Preferences {
  const kinds: unknown = JSON.parse(state.preferences.kinds_json)
  if (!Array.isArray(kinds) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(state.preferences.quiet_start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(state.preferences.quiet_end)) throw new Error('invalid preferences')
  return { kinds: kinds.filter((kind): kind is 'new_inquiry' | 'assigned_reply' => kind === 'new_inquiry' || kind === 'assigned_reply'), quietStart: state.preferences.quiet_start, quietEnd: state.preferences.quiet_end, quietAllowCritical: !!state.preferences.quiet_allow_critical, expectedVersion: state.preferences.version }
}

export function usePushSettings(open: boolean) {
  const identity = useStaffIdentity(), staffId = identity?.id
  const role = effectiveStaffRole(identity)
  const session = useSyncExternalStore(subscribeSession, readPermissionSessionSnapshot, () => null)
  const reason = session?.impersonation ? '代理ログイン中は通知の設定を変更できません。代理ログインを終了してから操作してください。' : role === 'viewer' ? PERMISSION_LOCK_REASON.viewer : undefined
  const canEdit = !!role && !reason && !!session
  const [state, setState] = useState<State | null>(null), [draft, setDraft] = useState<Preferences | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'identity-error'>('loading'), [busy, setBusy] = useState(false)
  const [error, setError] = useState(''), [info, setInfo] = useState(''), [conflict, setConflict] = useState(false)
  const [availability, setAvailability] = useState<Availability>('unsupported'), [deviceId, setDeviceId] = useState<string | null>(null)
  const gate = useRef(false), generation = useRef(0), mounted = useRef(false)
  const allowed = () => {
    const current = readStaffIdentity(), snapshot = readPermissionSessionSnapshot()
    return mounted.current && canEdit && current?.id === staffId && effectiveStaffRole(current) !== 'viewer' && !!snapshot && !snapshot.impersonation
  }
  const invalidate = useCallback(() => { generation.current++ }, [])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; invalidate() } }, [invalidate])
  const load = useCallback(async (keepDraft = false) => {
    const request = ++generation.current
    setStatus('loading'); setError(''); setInfo('')
    try {
      const result = await operatorPushApi.get()
      if (request !== generation.current || !mounted.current) return
      if (!result.success || !result.data || typeof result.data.configured !== 'boolean' || !Array.isArray(result.data.subscriptions)) throw new Error('invalid response')
      const next = draftFrom(result.data)
      setState(result.data); setDraft(previous => keepDraft && previous ? { ...previous, expectedVersion: next.expectedVersion } : next)
      setDeviceId(staffId ? currentDevice(staffId) : null); setAvailability(browserAvailability()); setStatus('ready'); setConflict(false)
    } catch { if (request === generation.current && mounted.current) { setStatus('error'); setState(null) } }
  }, [staffId])
  useEffect(() => {
    if (open && staffId) void load()
    else if (open) setStatus('identity-error')
    return invalidate
  }, [open, staffId, load, invalidate])
  const retryIdentity = async () => {
    if (gate.current) return
    gate.current = true; setStatus('loading')
    try { await loadStaffIdentity() } catch { /* Keep the retry available. */ }
    finally { gate.current = false; if (mounted.current && !readStaffIdentity()?.id) setStatus('identity-error') }
  }
  const dirty = !!state && !!draft && JSON.stringify(draftFrom(state)) !== JSON.stringify(draft)
  const run = async (task: () => Promise<void>) => {
    if (gate.current || !allowed() || !state || status !== 'ready') return
    gate.current = true; setBusy(true); setError(''); setInfo('')
    const request = generation.current
    try { await task() }
    catch (cause) {
      if (request !== generation.current || !allowed()) return
      if (cause instanceof ApiError && cause.code === 'vapid_not_configured') {
        setState(current => current ? { ...current, configured: false } : current)
      } else if (cause instanceof ApiError && isSaveConflict(cause) && cause.code === 'version_conflict') {
        setConflict(true); setError('ほかの端末で設定が変わりました。入力は残っています。最新を読み直してから保存してください。')
      } else setError(cause instanceof ApiError && cause.code === 'push_test_rate_limit' ? '試しに送れるのは1分に1回です。少し待ってください。' : '操作できませんでした。入力は残っています。通信とブラウザの通知設定を確認し、もう一度お試しください。')
    } finally { gate.current = false; if (mounted.current) { setAvailability(browserAvailability()); setBusy(false) } }
  }
  const receive = () => run(async () => {
    if (!state?.configured || availability !== 'ready' || !staffId) return
    const device = await registerDevice(state.vapidPublicKey, operatorPushApi.subscribe, allowed)
    if (!allowed()) return
    rememberDevice(staffId, device.id); setDeviceId(device.id)
    setState(current => current ? { ...current, subscriptions: [{ ...device, revoked_at: null }, ...current.subscriptions.filter(row => row.id !== device.id)] } : current)
    setInfo('この端末で受け取るようにしました。')
  })
  const remove = (id: string) => run(async () => {
    const result = await operatorPushApi.unsubscribe(id)
    if (!result.success) throw new Error('unsubscribe failed')
    if (!allowed()) return
    setState(current => current ? { ...current, subscriptions: current.subscriptions.map(row => row.id === id ? { ...row, revoked_at: new Date().toISOString() } : row) } : current)
    if (id === deviceId && staffId) {
      rememberDevice(staffId, null); setDeviceId(null)
      // Server revocation already succeeded; a closed browser registration is harmless.
      await releaseBrowserDevice().catch(() => {})
    }
    setInfo('端末の通知を外しました。')
  })
  const test = () => run(async () => {
    if (!state?.configured || !state.subscriptions.some(row => !row.revoked_at)) return
    const result = await operatorPushApi.test()
    if (!allowed()) return
    if (!result.success) throw new Error('test failed')
    setInfo(result.data.sent > 0 ? result.data.failed > 0 ? '一部の端末へ送りました。届かない端末は登録し直してください。' : '試しに送りました。届きましたか？' : '送れる端末がありません。端末を登録し直してください。')
  })
  const save = () => run(async () => {
    if (!state?.configured || !draft || !dirty || conflict) return
    if ([draft.quietStart, draft.quietEnd].some(value => quietTimeRequirement.check(value))) { setError('静かな時間の開始と終了を入力してください。入力は残っています。'); return }
    const result = await operatorPushApi.savePreferences(draft)
    if (!allowed()) return
    if (!result.success) throw new Error('save failed')
    setState(current => current ? { ...current, preferences: { ...current.preferences, kinds_json: JSON.stringify(draft.kinds), quiet_start: draft.quietStart, quiet_end: draft.quietEnd, quiet_allow_critical: draft.quietAllowCritical ? 1 : 0, version: result.data.version } } : current)
    setDraft({ ...draft, expectedVersion: result.data.version }); setInfo('通知の受け取り方を保存しました。')
  })
  const patch = (next: Partial<Preferences>) => { if (allowed() && !gate.current && state?.configured) setDraft(current => current ? { ...current, ...next } : current) }
  return { state, draft, status, busy, error, info, conflict, availability, deviceId, reason, canEdit, dirty, load, retryIdentity, receive, remove, test, save, patch }
}
