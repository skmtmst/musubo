import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

test('approval notification staging read-only checks', () => {
  const testFile = fileURLToPath(new URL('./approval-notifications-staging-readonly.test.mjs', import.meta.url));
  execFileSync(process.execPath, ['--test', testFile], { stdio: 'pipe' });
});
