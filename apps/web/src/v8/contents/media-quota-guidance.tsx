// 一覧の容量案内は API の state で文言と行動案を切り替える。
// 80%未満は何も足さない。80%以上は整理の案内、上限到達は保存不可の案内。
// 件数・KPIは quota の値だけを使い、画面内で推定しない。
import { ProgressBar } from '@/components/shared/progress'
import type { MediaQuota } from '@/lib/api'
import { formatMediaSize } from './media-usage-display'

export function MediaQuotaGuidance({
  quota,
  failed,
  onShowNearLimit,
}: {
  quota: MediaQuota | null
  failed: boolean
  onShowNearLimit: () => void
}) {
  if (!quota) {
    return (
      <p className={failed ? 'text-danger text-xs' : 'text-ink-faint text-xs'}>保存容量を確認できませんでした。</p>
    )
  }
  return (
    <>
      <div className="mt-1 ml-auto w-56">
        <ProgressBar appearance="quota" tone={quota.state === 'full' ? 'danger' : quota.state === 'warning' || quota.state === 'notice' ? 'warning' : undefined} value={Math.min(100, Math.round(quota.usageRate * 100))} label="保存容量" />
      </div>
      <p className="text-ink-faint mt-1 text-xs">残り {formatMediaSize(quota.remainingBytes)}{quota.reservedBytes > 0 ? `（送信のため確保中 ${formatMediaSize(quota.reservedBytes)} を含む）` : ''}</p>
      {quota.state === 'full' ? (
        <div className="mt-1">
          <p className="text-danger text-xs">保存容量の上限に達しました。新しいファイルは保存できません。</p>
          <button type="button" onClick={onShowNearLimit} className="text-action mt-0.5 text-xs underline">
            上限に近いものを見る
          </button>
        </div>
      ) : quota.state === 'warning' || quota.state === 'notice' ? (
        <div className="mt-1">
          <p className="text-warning text-xs">保存容量の80%以上を使っています。不要なファイルを整理してください。</p>
          <button type="button" onClick={onShowNearLimit} className="text-action mt-0.5 text-xs underline">
            上限に近いものを見る
          </button>
        </div>
      ) : null}
    </>
  )
}
