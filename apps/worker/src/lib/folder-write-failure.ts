/** Only fixed classifications: never retain messages, SQL, identifiers or values. */
export const FOLDER_WRITE_FAILURES = ['unique_folder_name','unique','foreign_key','not_null','check','schema_column','schema_table','raise_folder_conflict','raise_folder_assignment_invalid','raise_hq_folder_scope_invalid','type_error','unknown'] as const;
export type FolderWriteFailureReason = typeof FOLDER_WRITE_FAILURES[number];
export type FolderWriteOperation = 'tag_group_update' | 'folder_swap';
export function classifyFolderWriteFailure(error: unknown): FolderWriteFailureReason {
  const seen = new Set<unknown>();
  let value = error;
  for (let depth=0;depth<6 && value!=null && !seen.has(value);depth++) {
    seen.add(value);
    const object = typeof value === 'object' ? value as {message?:unknown;cause?:unknown} : undefined;
    const message = typeof value === 'string' ? value : typeof object?.message === 'string' ? object.message : '';
    if (/\bUNIQUE constraint failed:\s*folders\.account_id,\s*folders\.name\b/i.test(message)) return 'unique_folder_name';
    if (/\bUNIQUE constraint failed\b|\bSQLITE_CONSTRAINT_UNIQUE\b/i.test(message)) return 'unique';
    if (/\bFOREIGN KEY constraint failed\b|\bSQLITE_CONSTRAINT_FOREIGNKEY\b/i.test(message)) return 'foreign_key';
    if (/\bNOT NULL constraint failed\b/i.test(message)) return 'not_null';
    if (/\bCHECK constraint failed\b/i.test(message)) return 'check';
    if (/\bno such column\b/i.test(message)) return 'schema_column';
    if (/\bno such table\b/i.test(message)) return 'schema_table';
    if (/\bFOLDER_CONFLICT\b/.test(message)) return 'raise_folder_conflict';
    if (/\bfolder_assignment_invalid\b/.test(message)) return 'raise_folder_assignment_invalid';
    if (/\bHQ_FOLDER_SCOPE_INVALID\b/.test(message)) return 'raise_hq_folder_scope_invalid';
    if (value instanceof TypeError) return 'type_error';
    value = object?.cause;
  }
  return 'unknown';
}
export class FolderWriteFailure extends Error {
  readonly reason: FolderWriteFailureReason;
  constructor(error: unknown, readonly operation: FolderWriteOperation) {
    super('folder_write_failed');this.name='FolderWriteFailure';this.reason=classifyFolderWriteFailure(error);
  }
}
