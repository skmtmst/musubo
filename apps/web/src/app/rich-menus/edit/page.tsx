'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { DetailLoading } from '@/components/templates/detail-page'
import TargetMissing from '@/components/shared/target-missing'
import RichMenuCreateV8 from '../../../v8/rich-menus/new/create'
import RichMenuDetailV8 from '@/v8/rich-menu-edit/detail'
import RichMenusListV8 from '@/v8/rich-menus/list'

function RichMenuEditEntry() {
  const searchParams = useSearchParams()
  const groupId = searchParams.get('id') ?? ''
  if (!groupId) return <TargetMissing
    kind="unspecified"
    title="編集するリッチメニューが指定されていません"
    description="一覧から編集するリッチメニューを選び直してください。"
    backHref="/rich-menus"
    backLabel="リッチメニュー一覧へ戻る"
  />
  const step = searchParams.get('step')
  return step ? <RichMenuEditWindow groupId={groupId} step={step} /> : <RichMenuDetailV8 groupId={groupId} />
}

/**
 * 直す手順（step 付き）は窓で出す。下に置くのは、公開済みなら詳細、下書き（見せる詳細が無い）なら一覧。
 * 閉じると、下に見えている画面へ戻る。
 */
function RichMenuEditWindow({ groupId, step }: { groupId: string; step: string }) {
  const [draft, setDraft] = useState(false)
  return <>
    {draft ? <RichMenusListV8 /> : <RichMenuDetailV8 groupId={groupId} onDraft={() => setDraft(true)} />}
    <RichMenuCreateV8 editGroupId={groupId} initialStep={step} presentation="dialog"
      closeHref={draft ? '/rich-menus' : `/rich-menus/edit?id=${encodeURIComponent(groupId)}`} />
  </>
}

export default function RichMenuEditPage() {
  return <Suspense fallback={<DetailLoading />}><RichMenuEditEntry /></Suspense>
}
