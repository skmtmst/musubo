'use client'

import RichMenusListV8 from '@/v8/rich-menus/list'
import RichMenuCreateV8 from '../../../v8/rich-menus/new/create'

/** 作る手順は、一覧の上に開く窓で出す。この URL を開くと、一覧の上に窓が出た状態になる。 */
export default function NewRichMenuPage() {
  return <>
    <RichMenusListV8 />
    <RichMenuCreateV8 presentation="dialog" />
  </>
}
