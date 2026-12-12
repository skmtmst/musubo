import TargetMissing from '@/components/shared/target-missing'

const REQUEST = {
  owner: 'オーナーに権限を頼んでください。',
  hq: '統括の管理者に権限を頼んでください。',
} as const

/**
 * 統括の料金まわりで、見る権限が無いときの1枚。押しても直らないので再試行は出さない。
 * 題と頼む先の1行は固定にし、API が返す理由の文は出さない。
 */
export default function BillingForbidden({ ask }: { ask: keyof typeof REQUEST }) {
  return <TargetMissing kind="forbidden" title="この画面を見る権限がありません" description={REQUEST[ask]} />
}
