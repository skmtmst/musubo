import {expect,it} from 'vitest';
import {classifyFolderWriteFailure} from './folder-write-failure.js';
it.each([
 ['D1_ERROR: UNIQUE constraint failed: folders.account_id, folders.name','unique_folder_name'],
 ['D1_ERROR: FOREIGN KEY constraint failed','foreign_key'],
 ['D1_ERROR: no such column: private_column','schema_column'],
 ['D1_ERROR: no such table: private_table','schema_table'],
 ['D1_ERROR: folder_assignment_invalid','raise_folder_assignment_invalid'],
 ['D1_ERROR: FOLDER_CONFLICT','raise_folder_conflict'],
 ['CHECK constraint failed: customer-private','check'],
 ['NOT NULL constraint failed: folders.name','not_null'],
 ['D1_ERROR: private name token=secret-value','unknown'],
])('分類は固定値のみ: %s',(message,expected)=>{
 expect(classifyFolderWriteFailure(new Error(message))).toBe(expected);
 expect(classifyFolderWriteFailure({cause:new Error(message)})).toBe(expected);
});
it('型と循環を処理し、自由文を返さない',()=>{
 expect(classifyFolderWriteFailure(new TypeError('private'))).toBe('type_error');
 const cyclic:{cause?:unknown}={};cyclic.cause=cyclic;
 expect(classifyFolderWriteFailure(cyclic)).toBe('unknown');
 expect(classifyFolderWriteFailure('folder_assignment_invalid customer-private')).toBe('raise_folder_assignment_invalid');
});

import { safeFolderWriteDiagnostic, normalizedHarnessErrorPath } from '../services/slack-error-summary.js';
it('既存の記録へ渡す分類も許可済みの固定値だけにする', () => {
 const base={source:'worker' as const,message:'unhandled_worker_error',folderWrite:{operation:'tag_group_update',reason:'schema_column'}};
 expect(safeFolderWriteDiagnostic(base)).toBe('folder_write=tag_group_update; sqlite_failure=schema_column');
 expect(safeFolderWriteDiagnostic({...base,folderWrite:{operation:'private-id',reason:'schema_column'}})).toBeUndefined();
 expect(safeFolderWriteDiagnostic({...base,folderWrite:{operation:'tag_group_update',reason:'private-name'}})).toBeUndefined();
 expect(safeFolderWriteDiagnostic({...base,source:'admin'})).toBeUndefined();
 expect(normalizedHarnessErrorPath('PATCH /api/tag-groups/private-id?token=secret')).toBe('/api/tag-groups');
});
