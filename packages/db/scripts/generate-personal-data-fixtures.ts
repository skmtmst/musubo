import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { personalDataMarkerMatrix, retainedMarkerColumns } from '../test/personal-data-matrix.js';

const root = join(import.meta.dirname, '..');
const db = new Database(':memory:');
try {
  db.exec(readFileSync(join(root, 'bootstrap.sql'), 'utf8'));
  const directory = join(root, 'test/fixtures');
  mkdirSync(directory, { recursive: true });
  const exclusions = personalDataMarkerMatrix(db).filter(column => column.reasons.length > 0);
  writeFileSync(join(directory, 'personal-data-marker-constraints.json'), JSON.stringify(exclusions, null, 2) + '\n');
  writeFileSync(join(directory, 'personal-data-retained-text.json'), JSON.stringify(retainedMarkerColumns(), null, 2) + '\n');
  console.log(`制約付きTEXT ${exclusions.length}列・保持TEXT ${retainedMarkerColumns().length}列。差分の確認が必要です。`);
} finally { db.close(); }
