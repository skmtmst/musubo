import type { EventListItem } from '@/lib/api'
import { requiredText, type FormRequirement } from '@/lib/form-requirement'

/** 公開に要る物の検証。作る画面の「公開する」と、一覧の右の欄の「公開まで、あと N つ」は同じ条件を使う。 */
export const eventRequirements = {
  name: requiredText('イベント名を入れてください'),
  date: requiredText('日付を選んでください'),
  start: requiredText('開始の時刻を入れてください'),
  end: requiredText('終わりの時刻を入れてください'),
  capacity: { required: true, check: value => Number.isInteger(Number(value)) && Number(value) >= 1 ? null : '定員は1以上の数で入れてください' } satisfies FormRequirement,
}

/**
 * 保存済みのイベントで、公開に要る物が済んでいるか。名前・日時（これからの回）・定員の3つ。
 * 日時は「これからの回」があること（日付・開始・終わりの時刻をそろえて作った回）。
 */
export function eventPublishChecklist(item: Pick<EventListItem, 'name' | 'next_slot_starts_at' | 'total_capacity'>) {
  const capacityOk = item.total_capacity != null && eventRequirements.capacity.check(String(item.total_capacity)) === null
  return [
    { id: 'name', label: 'イベント名', done: eventRequirements.name.check(item.name) === null },
    { id: 'schedule', label: 'これからの日時', done: Boolean(item.next_slot_starts_at) },
    { id: 'capacity', label: capacityOk ? `定員 ${item.total_capacity}人` : '定員', done: capacityOk },
  ]
}
