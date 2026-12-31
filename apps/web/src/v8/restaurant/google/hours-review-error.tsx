import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'

export const MISSING_WEEKDAYS = '7曜日すべての営業時間を入れてください。'

export function HoursReviewError({error,onEditWeekdays,onRetry,disabled=false}:{error:string;onEditWeekdays?:()=>void;onRetry?:()=>void;disabled?:boolean}) {
 const missing=error===MISSING_WEEKDAYS
 return <Notice tone="danger" action={missing&&onEditWeekdays?<Button presentation="hours" size="field" disabled={disabled} onClick={onEditWeekdays}>曜日の営業時間を入力する</Button>:onRetry?<Button presentation="hours" size="field" disabled={disabled} onClick={onRetry}>もう一度確認する</Button>:undefined}>{error}</Notice>
}
