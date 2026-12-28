import { redirect } from 'next/navigation'

/** 前の「手数料・報酬の設定」。いまは「代理店」の中の代理店報酬。 */
export default function Page() {
  redirect('/ops/agencies?tab=patterns')
}
