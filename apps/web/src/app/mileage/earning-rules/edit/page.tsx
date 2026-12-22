'use client'
import V8EarningRuleEdit from './v8-earning-rule-edit'
import EditorSourceGuard from '@/v8/mileage/editor-source-guard'



export default function EditMileageRulePage() {

  return <EditorSourceGuard title="たまる決めごとを編集"><V8EarningRuleEdit /></EditorSourceGuard>
}
