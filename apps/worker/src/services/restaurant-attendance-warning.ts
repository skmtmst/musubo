import { reservationInstant, type ReservationBoardEntry } from '@line-crm/shared';
import { tzDateStr } from './availability.js';

/** 操作の可否は変えず、画面が未来の予約への来店を確認するための情報だけ返す。 */
export function restaurantAttendanceWarning(row:Record<string,unknown>,now=new Date()):ReservationBoardEntry['attendanceWarning'] {
  /* 来店の印（rt_seat_visit_marks）がすでにある予約は、来店を付け直す操作ではないので確かめない。 */
  if (!['pending','confirmed'].includes(String(row.status)) || row.departed_at || row.arrived_at || typeof row.store_timezone !== 'string') return null;
  const startsAt=reservationInstant(row.starts_at);
  if (!Number.isFinite(Date.parse(startsAt))) return null;
  const timezone=row.store_timezone;
  try {
    const today=tzDateStr(timezone,now),reservationDate=tzDateStr(timezone,new Date(startsAt));
    return reservationDate>today ? {code:'future_reservation',requiresConfirmation:true,reservationDate,today,timezone,startsAt} : null;
  } catch(error) {
    if(error instanceof RangeError)return null;
    throw error;
  }
}
