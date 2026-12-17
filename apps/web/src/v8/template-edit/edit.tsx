'use client'

import type { ReactNode } from 'react'

/*
 * ★V8 テンプレートの作る・編集の入口（/templates/edit）。
 * 受け付ける指定は今の画面と同じ：?id=（編集）・?visual=1（見本の中身）・
 * ?kind=coupon|research（資産の作る画面）・?kind=rich_message（リッチメッセージを作る ）・
 * ?example=<見本の番号>（見本から作る F-5：メッセージを作るに見本の名前と本文を入れて開く）。
 */
import { useEffect, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import TargetMissing from '@/components/shared/target-missing'
import TemplateMessageEditor from './message'
import TemplateAssetEditor from './asset'
import TemplateRichEditor from './rich'
import TemplateRichVideoEditor from './rich-video'

/** クーポンは独立した画面へ移した。今までの住所（?kind=coupon・?id= つきも）は新しい住所へ送る。 */
function CouponMoved({ id }: { id: string | null }) {
  const router = useRouter()
  useEffect(() => { router.replace(id ? `/coupons/edit?id=${encodeURIComponent(id)}` : '/coupons/edit') }, [id, router])
  return <ListState kind="loading" title="クーポンの画面を開いています" />
}

export default function TemplateEditV8({ listBehind }: {
  /** リッチメッセージを作る窓の下に置く一覧。渡すと窓で出し、渡さなければ今までどおりページで出す。 */
  listBehind?: ReactNode
} = {}) {
  const params = useSearchParams()
  const id = params.get('id')
  const kind = params.get('kind')
  const visual = params.get('visual') === '1'
  const example = params.get('example')
  const inFlightRichVideoSavesRef = useRef(new Set<string>())
  const inFlightAssetSavesRef = useRef(new Set<string>())
  const knownKind = kind === null || kind === '' || kind === 'message' || kind === 'rich_video' || kind === 'rich_message' || kind === 'coupon' || kind === 'research'
  if (!knownKind || (kind === 'rich_message' && id)) return <TargetMissing kind="unspecified" pageHeading title="テンプレートの種類を確認できません" description="一覧から対象を選び直してください。" backHref="/templates" backLabel="テンプレート一覧へ戻る" />
  if (kind === 'rich_video') return <TemplateRichVideoEditor key={`${id ?? 'new'}`} id={id} visual={visual} inFlightSaves={inFlightRichVideoSavesRef.current} />
  /* リッチメッセージを作る手順は、一覧の上に開く窓で出す。 */
  if (kind === 'rich_message') return <>{listBehind}<TemplateRichEditor visual={visual} presentation={listBehind ? 'dialog' : 'page'} /></>
  if (kind === 'coupon') return <CouponMoved id={id} />
  if (kind === 'research') return <TemplateAssetEditor key={`${kind}:${id ?? 'new'}`} id={id} kind={kind} visual={visual} inFlightSaves={inFlightAssetSavesRef.current} />
  return <TemplateMessageEditor id={id} visual={visual} example={example} />
}
