import { dataKeptUntilJst } from '@line-crm/shared'

/** データが残る最終日を、画面に出す形にする。 */
export const keptUntilLabel = (endAt: string) => new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric',
}).format(new Date(`${dataKeptUntilJst(endAt)}T12:00:00+09:00`))
