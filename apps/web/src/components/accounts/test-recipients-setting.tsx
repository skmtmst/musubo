'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { withHonorific } from '@line-crm/shared'
import { api } from '@/lib/api'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import CloseButton from '@/components/shared/close-button'
import { TextField as SharedTextField } from '@/components/shared/text-field'

interface Friend {
  id: string
  displayName: string
  pictureUrl: string | null
}

interface LoginUserCandidate extends Friend {
  staffId?: string
  staffName: string
  sameAccount: boolean
}

interface TestRecipientsSettingProps {
  accountId: string
}

export default function TestRecipientsSetting({ accountId }: TestRecipientsSettingProps) {
  const saveErrors = useSaveFormErrors()
  const [recipients, setRecipients] = useState<Friend[]>([])
  /** ブロックしていて届かない人。書き戻す時に黙って消さない。 */
  const [unreachable, setUnreachable] = useState<{ id: string; displayName: string }[]>([])
  const revisionRef = useRef(0)
  const [loginUsers, setLoginUsers] = useState<LoginUserCandidate[]>([])
  const [loading, setLoading] = useState(true)
  // 読み込み失敗と未設定を分ける。失敗を黙って空配列にすると「未設定」の嘘を出す。
  const [loadError, setLoadError] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [search, setSearch] = useState('')
  const [searchResults, setSearchResults] = useState<Friend[]>([])
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  // アカウント切替後に遅れて届いた応答が別アカウントの送信先を上書きしないよう、
  // 読み込みごとに世代を進めて最新のものだけを描く。
  const generationRef = useRef(0)

  const load = useCallback(async () => {
    const generation = ++generationRef.current
    setLoading(true)
    setLoadError(false)
    const [recipientResult, loginUserResult] = await Promise.allSettled([
      api.accountSettings.getTestRecipients(accountId),
      api.accountSettings.getTestRecipientLoginUsers(accountId),
    ])
    if (generationRef.current !== generation) return
    let failed = false
    /*
     * 配列でない応答は無いものとして扱う。そのまま置くと
     * `recipients.filter` で画面ごと落ちる（全ルート監査 A1、2026-09-25）。
     */
    if (recipientResult.status === 'fulfilled' && recipientResult.value.success && Array.isArray(recipientResult.value.data)) {
      setRecipients(recipientResult.value.data)
      setUnreachable(recipientResult.value.unreachable ?? [])
      revisionRef.current = recipientResult.value.confirmationRevision
    } else {
      failed = true
    }
    if (loginUserResult.status === 'fulfilled' && loginUserResult.value.success && Array.isArray(loginUserResult.value.data)) {
      setLoginUsers(loginUserResult.value.data)
    } else {
      failed = true
    }
    setLoadError(failed)
    setLoading(false)
  }, [accountId])

  useEffect(() => {
    setSearch('')
    setSearchResults([])
    void load()
  }, [load])

  // Debounced friend search
  useEffect(() => {
    if (search.length < 2) { setSearchResults([]); return }
    let cancelled = false
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        // The worker now ranks friends by match quality (exact > prefix >
        // word-start > generic substring) before created_at DESC. So
        // `limit: 10` here gives 10 best matches across the entire account,
        // not "10 newest containing the substring". Fixes the long-standing
        // issue where the operator's own friend record (day-one) was buried
        // by recently-added friends sharing the same substring.
        // includeTags=false: tags not rendered here; skipping the per-row
        // tag fetch turns ~11 D1 reads/keystroke into 2 (count + list).
        const res = await api.friends.list({ search, accountId, limit: 10, includeTags: false })
        if (cancelled) return
        if (res.success) {
          const existing = new Set(recipients.map(r => r.id))
          const items = (res.data as unknown as { items: Friend[] }).items ?? res.data
          setSearchResults(
            (Array.isArray(items) ? items : [])
              .filter((f: Friend) => !existing.has(f.id))
              .map((f: Friend) => ({ id: f.id, displayName: f.displayName, pictureUrl: f.pictureUrl }))
          )
        }
      } catch (saveFailure) {
        saveErrors.capture(saveFailure) /* ignore */ }
      finally { if (!cancelled) setSearching(false) }
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [search, accountId, recipients, saveErrors])

  const save = async (kept: Friend[], blocked: { id: string; displayName: string }[], staffFriend?: { staffId: string; friendId: string }) => {
    if (saving) return
    setRecipients(kept)
    setUnreachable(blocked)
    setSaving(true)
    setSaveError('')
    try {
      const res = await api.accountSettings.updateTestRecipients(accountId, [...kept, ...blocked].map((person) => person.id), staffFriend, revisionRef.current)
      if (!res.success) throw new Error('save failed')
      revisionRef.current += 1
    } catch (saveFailure) {
      const fieldFailure = saveErrors.capture(saveFailure)
      // 保存だけ失敗したのに一覧へ出続けると「入っている」と誤認させる。
      // 失敗を表示し、サーバの真値へ戻す。
      if (!fieldFailure) setSaveError(japaneseDetailOf(saveFailure) || 'テスト送信先を保存できませんでした。時間をおいて、もう一度お試しください。')
      void load()
    } finally { setSaving(false) }
  }
  const addRecipient = (friend: Friend, staffId?: string) => {
    setSearch('')
    setSearchResults([])
    return save([...recipients, friend], unreachable, staffId ? { staffId, friendId: friend.id } : undefined)
  }
  const removeRecipient = (friendId: string) => save(recipients.filter((person) => person.id !== friendId), unreachable.filter((person) => person.id !== friendId))

  if (loading) return <SaveErrorScope errors={saveErrors}><p className="text-xs text-ink-faint">読み込み中…</p></SaveErrorScope>
  if (loadError) {
    return (
      <SaveErrorScope errors={saveErrors}>
      <div className="mt-3">
        <p className="text-danger text-xs">テスト送信先を読み込めませんでした。通信状態を確認してください。</p>
        <button type="button" onClick={() => void load()} className="text-action mt-1 text-xs hover:underline">
          再読み込み
        </button>
      </div></SaveErrorScope>
    )
  }

  const recipientIds = new Set(recipients.map((recipient) => recipient.id))
  const availableLoginUsers = loginUsers.filter(
    (candidate) => candidate.sameAccount && !recipientIds.has(candidate.id),
  )

  return (
    <SaveErrorScope errors={saveErrors}>
    <div className="mt-3">
      {saveError ? <p className="text-danger mb-2 text-xs">{saveError}</p> : null}

      {/* Current recipients */}
      {recipients.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {recipients.map(r => (
            <span key={r.id} className="inline-flex items-center gap-1 px-2 py-1 bg-status-info-soft text-action rounded-pill text-xs">
              {r.pictureUrl && <img width={16} height={16} src={r.pictureUrl} alt="" className="w-4 h-4 rounded-pill" />}
              {r.displayName}
              <CloseButton aria-label={`${r.displayName}を外す`} onClick={() => removeRecipient(r.id)} />
            </span>
          ))}
        </div>
      )}

      {unreachable.length > 0 && <Notice tone="warn">LINEをブロックしているため、テストが届かない人がいます。<span className="mt-2 flex flex-wrap gap-2">{unreachable.map((person) => <Button key={person.id} size="compact" disabled={saving} onClick={() => void removeRecipient(person.id)}>{`${(withHonorific(person.displayName) || 'お名前未登録')}を外す`}</Button>)}</span></Notice>}

      {/* LINE連携済みのログインユーザーは、友だち検索に埋もれないよう常に候補へ出す。 */}
      {availableLoginUsers.length > 0 && (
        <div className="mb-2 rounded-control border border-accent-border bg-accent-soft/60 p-2">
          <p className="mb-1.5 text-micro font-medium text-success">ログインユーザーから追加</p>
          <div className="flex flex-wrap gap-1.5">
            {availableLoginUsers.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                onClick={() => addRecipient(candidate, candidate.staffId)}
                className="inline-flex items-center gap-1.5 rounded-pill border border-accent-border bg-canvas px-2 py-1 text-xs font-medium text-success hover:border-accent hover:bg-accent-soft"
                title={`${candidate.staffName}をテスト送信先に追加`}
              >
                {candidate.pictureUrl ? (
                  <img width={16} height={16} src={candidate.pictureUrl} alt="" className="h-4 w-4 rounded-pill" />
                ) : (
                  <span className="flex h-4 w-4 items-center justify-center rounded-pill bg-accent-soft text-micro font-medium">{candidate.staffName.charAt(0)}</span>
                )}
                <span>{candidate.staffName}</span>
                <span aria-hidden="true" className="text-success">＋</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Search to add */}
      <div className="relative">
        <SaveErrorField names={["search"]}><SharedTextField
          type="text"
          placeholder="友だちを検索して追加…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          bordered
          padding="sm"
          textSize="caption"
          lineHeight="tight"
        /></SaveErrorField>
        {searching && <span className="absolute right-2 top-1.5 text-xs text-ink-faint">検索中…</span>}
        {saving && <span className="absolute right-2 top-1.5 text-xs text-success">保存中…</span>}

        {searchResults.length > 0 && (
          <ul className="absolute z-10 top-full left-0 right-0 mt-1 bg-canvas border border-hairline rounded-control shadow-float max-h-40 overflow-y-auto">
            {searchResults.map(f => (
              <li key={f.id}>
                <button
                  onClick={() => addRecipient(f)}
                  className="w-full flex items-center gap-2 px-3 py-2 hover:bg-surface-pearl text-left text-xs"
                >
                  {f.pictureUrl ? (
                    <img width={20} height={20} src={f.pictureUrl} alt="" className="w-5 h-5 rounded-pill" />
                  ) : (
                    <div className="w-5 h-5 rounded-pill bg-shell-gray" />
                  )}
                  {f.displayName}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div></SaveErrorScope>
  )
}
