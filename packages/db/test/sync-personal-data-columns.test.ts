import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { syncPersonalDataColumns } from '../scripts/sync-personal-data-columns.js';

const root = join(import.meta.dirname, '..');
const guide = 'packages/db/PERSONAL-DATA-LEDGER.md';

it('既存の判断と書式を保ち、列の増減を同期して未分類のままでは台帳試験を通さない', () => {
  const scratch = mkdtempSync(join(root, 'test/ledger-sync-'));
  const names = ['personal-data-columns.json', 'personal-data-text-columns.json'];
  try {
    mkdirSync(join(scratch, 'src'));
    const bootstrap = readFileSync(join(root, 'bootstrap.sql'), 'utf8');
    writeFileSync(join(scratch, 'bootstrap.sql'), bootstrap);
    const originals = names.map(name => readFileSync(join(root, 'src', name), 'utf8'));
    names.forEach((name, index) => writeFileSync(join(scratch, 'src', name), originals[index]));
    syncPersonalDataColumns(scratch);
    names.forEach((name, index) => expect(readFileSync(join(scratch, 'src', name), 'utf8')).toBe(originals[index]));

    const previous = JSON.parse(originals[0]);
    const text = JSON.parse(originals[1]);
    const purePurgeTable = Object.keys(text).find(table => !Object.hasOwn(previous, table))!;
    const withRemoved = structuredClone(previous);
    withRemoved.tenants.removed_column = { action: 'clear', reason: '消去', type: 'TEXT', empty: 'null' };
    withRemoved.removed_table = { id: { action: 'keep', reason: '内部ID', type: 'TEXT' } };
    writeFileSync(join(scratch, 'src', names[0]), JSON.stringify(withRemoved));
    writeFileSync(join(scratch, 'bootstrap.sql'), bootstrap + `
      CREATE TABLE ledger_sync_probe(id TEXT, address TEXT);
      ALTER TABLE tenants ADD COLUMN ledger_sync_phone TEXT;
      ALTER TABLE "${purePurgeTable}" ADD COLUMN ledger_sync_note TEXT;`);
    syncPersonalDataColumns(scratch);
    const ledger = JSON.parse(readFileSync(join(scratch, 'src', names[0]), 'utf8'));
    const nextText = JSON.parse(readFileSync(join(scratch, 'src', names[1]), 'utf8'));
    expect(ledger.tenants.removed_column).toBeUndefined();
    expect(ledger.removed_table).toBeUndefined();
    for (const [table, columns] of Object.entries(previous)) {
      for (const [column, decision] of Object.entries(columns as object)) expect(ledger[table][column]).toEqual(decision);
    }
    expect(ledger.ledger_sync_probe.address.action).toBe('REVIEW_REQUIRED');
    expect(ledger.tenants.ledger_sync_phone.action).toBe('REVIEW_REQUIRED');
    expect(ledger[purePurgeTable]).toBeUndefined();
    expect(nextText[purePurgeTable]).toContain('ledger_sync_note');
    expect(nextText.ledger_sync_probe).toEqual(['id', 'address']);

    // 使い捨ての値を既存の台帳試験に渡し、実際に失敗することと案内を確認する。
    const probe = join(scratch, 'probe.test.ts');
    writeFileSync(probe, `import { vi } from 'vitest';
      vi.mock('node:fs', async original => {
        const fs = await original();
        return { ...fs, readFileSync: (path, ...args) => fs.readFileSync(
          String(path) === ${JSON.stringify(join(root, 'bootstrap.sql'))} ? ${JSON.stringify(join(scratch, 'bootstrap.sql'))} : path, ...args) };
      });
      vi.mock('../../src/personal-data-columns.json', async () => {
        const fs = await import('node:fs');
        return { default: JSON.parse(fs.readFileSync(${JSON.stringify(join(scratch, 'src', names[0]))}, 'utf8')) };
      });
      await import('../../src/personal-data-columns.test.ts');
    `);
    const child = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', probe,
      '--maxWorkers=1', '--testNamePattern', '残り得る全表'], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    const output = child.stdout + child.stderr;
    expect(child.status, output).toBe(1);
    expect(output).toContain('AssertionError');
    expect(output).toContain('REVIEW_REQUIRED');
    expect(output).toContain(guide);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 60_000);
