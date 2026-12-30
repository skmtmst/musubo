import { useCallback, useEffect, useState } from 'react'
import { describeApiFailure, isSaveConflict } from '@/components/shared/api-error-message'
import { lineDeliveryApi, type LineDeliverySettings } from '@/lib/api/helpers/line-delivery'

/** デリバリーの設定の読み込みと保存。「メニューと値段」と「設定」が同じ物を使う。 */
export function useLineSettings(accountId: string | null) {
  const [saved, setSaved] = useState<LineDeliverySettings | null>(null)
  const [draft, setDraft] = useState<LineDeliverySettings | null>(null)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  /** ほかの人が先に保存した。読み直すまで、何度押しても保存できない。 */
  const [stale, setStale] = useState(false)
  const show = useCallback((data: LineDeliverySettings) => { setSaved(data); setDraft(data); setStale(false); setError('') }, [])
  const load = useCallback(async () => {
    if (!accountId) return
    setFailed(false)
    try { show((await lineDeliveryApi.settings(accountId)).data) } catch { setFailed(true) }
  }, [accountId, show])
  useEffect(() => { void load() }, [load])
  const save = async () => {
    if (!accountId || !draft) return
    setBusy(true); setError('')
    try { show((await lineDeliveryApi.save(accountId, draft)).data) } catch (cause) { setStale(isSaveConflict(cause)); setError(describeApiFailure(cause, '保存')) } finally { setBusy(false) }
  }
  /** 窓の中で決めた事を、すぐに保存する。できなければ理由を返す。 */
  const commit = async (change: Partial<LineDeliverySettings>): Promise<string> => {
    if (!accountId || !saved) return ''
    try { show((await lineDeliveryApi.save(accountId, { ...saved, ...change })).data); return '' } catch (cause) {
      if (!isSaveConflict(cause)) return describeApiFailure(cause, '保存')
      await load()
      return 'ほかの人が先に変えました。最新の内容を読み込んだので、確かめてからもう一度保存してください'
    }
  }
  return { commit, draft, failed, error, stale, busy, load, save, put: (change: Partial<LineDeliverySettings>) => setDraft((now) => now && { ...now, ...change }), reset: () => { setDraft(saved); setError('') }, dirty: JSON.stringify(saved) !== JSON.stringify(draft) }
}
