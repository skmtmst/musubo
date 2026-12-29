import TargetMissing from '@/components/shared/target-missing'

const REQUEST = {
  owner: 'オーナーに権限を頼んでください。',
  hq: '統括の管理者に権限を頼んでください。',
} as const

/**
 * 統括の料金まわりで、見る権限が無いときの1枚。押しても直らないので再試行は出さない。
 * 題と頼む先の1行は固定にし、API が返す理由の文は出さない。
 */
export default function BillingForbidden({ ask, invoices = false, impersonating = false }: { ask: keyof typeof REQUEST; invoices?: boolean; impersonating?: boolean }) {
  return <TargetMissing kind="forbidden" title={impersonating ? "代理ログイン（閲覧）中はこの画面を見られません" : invoices ? "請求書を見る権限がありません" : "この画面を見る権限がありません"} description={impersonating ? "書き込みに切り替えてから操作してください。" : REQUEST[ask]} />
}
