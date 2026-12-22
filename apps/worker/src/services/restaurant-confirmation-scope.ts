/** 送り方は送達の成否に関わらず固定。結果不明でもフォローを別便として追加しない。 */
export function standardConfirmationChosenSql(accountColumn: string, reservationColumn: string, versionColumn: string) {
  for (const column of [accountColumn, reservationColumn, versionColumn]) if (!/^[a-z_]+(\.[a-z_]+)?$/.test(column)) throw new Error('invalid_confirmation_scope');
  return `EXISTS(SELECT 1 FROM workflow_steps confirmation WHERE confirmation.scope_id='line:'||${accountColumn}
    AND confirmation.process_kind='booking_line_delivery' AND confirmation.step_key='send'
    AND confirmation.subject_id='restaurant-confirmation:'||${reservationColumn}||':'||${versionColumn}
    AND json_extract(confirmation.input_json,'$.snapshot.route')='standard')`;
}
