/** 標準を選んだ後は送り方を固定。結果不明でもフォローを別便として追加しない。 */
export function standardConfirmationChosenSql(accountColumn: string, reservationColumn: string, versionColumn: string) {
  for (const column of [accountColumn, reservationColumn, versionColumn]) if (!/^[a-z_]+(\.[a-z_]+)?$/.test(column)) throw new Error('invalid_confirmation_scope');
  return `EXISTS(SELECT 1 FROM workflow_steps confirmation WHERE confirmation.scope_id='line:'||${accountColumn}
    AND confirmation.process_kind='booking_line_delivery' AND confirmation.step_key='send'
    AND confirmation.subject_id='restaurant-confirmation:'||${reservationColumn}||':'||${versionColumn}
    AND json_extract(confirmation.input_json,'$.snapshot.route')='standard')`;
}

/** 標準文への切替と、フォローの物理送信開始を同じ行で排他にする。新しい表は作らない。 */
export async function claimRestaurantConfirmationFollowup(db: D1Database, eventId: string, owner: string,
  guard: {sql:string;binds:unknown[]}) {
  const ref=await db.prepare(`SELECT w.scope_id,w.subject_id FROM workflow_steps w JOIN rt_reservation_events e
    ON w.scope_id='line:'||e.line_account_id AND w.subject_id='restaurant-confirmation:'||e.reservation_id||':'||e.reservation_version
    WHERE e.id=? AND e.event_type='restaurant.reservation.created' AND w.process_kind='booking_line_delivery' AND w.step_key='send'`)
    .bind(eventId).first<{scope_id:string;subject_id:string}>();
  // 店の手入力など、この最低限の確認を持たない予約は既存の送り方を保つ。
  if(!ref)return true;
  const result=await db.prepare(`UPDATE workflow_steps SET
    input_json=json_set(input_json,'$.snapshot.followupOwner',?),
    status=CASE WHEN attempt_count=0 THEN 'unknown' ELSE status END,
    error_code=CASE WHEN attempt_count=0 THEN 'restaurant_followup_started' ELSE error_code END,
    first_attempt_at=COALESCE(first_attempt_at,?),attempt_count=MAX(attempt_count,1),updated_at=?
    WHERE scope_id=? AND process_kind='booking_line_delivery' AND subject_id=? AND step_key='send'
      AND json_extract(input_json,'$.snapshot.route')='followup'
      AND ((status='canceled' AND attempt_count=0) OR json_extract(input_json,'$.snapshot.followupOwner')=?)
      AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=json_extract(workflow_steps.input_json,'$.snapshot.reservationId')
        AND r.customer_version>=json_extract(workflow_steps.input_json,'$.snapshot.version') AND r.status='confirmed'
        AND julianday(r.starts_at)=julianday(json_extract(workflow_steps.input_json,'$.snapshot.startsAt'))
        AND r.guest_count=json_extract(workflow_steps.input_json,'$.snapshot.guestCount')
        AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=r.id
          AND newer.customer_version>json_extract(workflow_steps.input_json,'$.snapshot.version') AND newer.valid=1))
      AND (${guard.sql})`).bind(owner,Date.now(),Date.now(),ref.scope_id,ref.subject_id,owner,...guard.binds).run();
  return result.meta.changes===1;
}

/** 同じ実行の後続の吹き出しは許可し、別の実行や標準文へは渡さない。 */
export async function completeRestaurantConfirmationFollowup(db:D1Database,eventId:string,owner:string){
  await db.prepare(`UPDATE workflow_steps SET status='succeeded',error_code=NULL,updated_at=?
    WHERE process_kind='booking_line_delivery' AND step_key='send' AND json_extract(input_json,'$.snapshot.route')='followup'
      AND json_extract(input_json,'$.snapshot.followupOwner')=?
      AND EXISTS(SELECT 1 FROM rt_reservation_events e WHERE e.id=? AND e.event_type='restaurant.reservation.created'
        AND workflow_steps.scope_id='line:'||e.line_account_id
        AND workflow_steps.subject_id='restaurant-confirmation:'||e.reservation_id||':'||e.reservation_version)`)
    .bind(Date.now(),owner,eventId).run();
}
