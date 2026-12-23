import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import { findMediaReferences } from './media-reference-guard.js';
import { MEDIA_REFERENCE_SOURCES } from './media-reference-sources.js';
import { MEDIA_USAGE_SCAN_COLUMNS } from './media-usage-scan.js';

/*
 * 画像の住所・メディアID・本文を持ち得る列を足したら、ここで赤くなる。
 *
 * DB の列の一覧（bootstrap.sql）から候補の列を拾い、どれも
 * 「確かめる一覧」（media-reference-sources.ts）か
 * 「理由つきの対象外」（media-reference-ledger.json）のどちらかに入っていることを確かめる。
 * どちらにも無い列は、画像を消す前の確認から黙って漏れる。
 */

type VersionRow = { current: string; pinned: string; reserved: string; pending: string; outside: string };
type Ledger = { reasons: Record<string, string>; notes?: Record<string, string>; versions: Record<string, VersionRow>; excluded: Record<string, Record<string, string[]>> };
const ledger = JSON.parse(readFileSync(join(import.meta.dirname, 'media-reference-ledger.json'), 'utf8')) as Ledger;

/** 画像の住所・メディアID・本文を持ち得る列の名前。 */
export const CANDIDATE_COLUMN = /(image|photo|icon|logo|media|picture|avatar|thumbnail|banner|cover|r2_key|(^|_)url$|_urls?_|content|bubbles|payload|snapshot|definition|layout|message|_json$|^body|_body$|body_|settings$|value$)/i;
const NUMERIC = new Set(['INTEGER', 'REAL', 'NUMERIC', 'BOOLEAN']);

let testDb: SqliteD1;

function candidateColumns(raw: Database.Database): string[] {
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
  return tables.flatMap(({ name }) => (raw.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string; type: string }>)
    .filter(column => !NUMERIC.has(column.type.toUpperCase()) && CANDIDATE_COLUMN.test(column.name))
    .map(column => `${name}.${column.name}`));
}

function checkedColumns(): Set<string> {
  return new Set(MEDIA_REFERENCE_SOURCES.flatMap(source =>
    [...source.text ?? [], ...source.ids ?? [], ...source.coveredText ?? [], ...source.coveredIds ?? []].map(column => `${source.table}.${column}`)));
}

function excludedColumns(): Map<string, string> {
  const result = new Map<string, string>();
  for (const [table, byReason] of Object.entries(ledger.excluded)) {
    for (const [reason, columns] of Object.entries(byReason)) for (const column of columns) result.set(`${table}.${column}`, reason);
  }
  return result;
}

/** 版を持つ表のうち、画像を持ち得る列があるもの（画像そのもの・統括の原本・画像の入らない列だけの表は除く）。 */
const VERSION_TABLE = /_versions$|_version_steps$/;
const NOT_VERSION_MATRIX = new Set(['notMedia', 'mediaSelf', 'hqPrivate']);
function versionTablesWithMedia(raw: Database.Database): string[] {
  const excluded = excludedColumns();
  return [...new Set(candidateColumns(raw)
    .filter(column => VERSION_TABLE.test(column.split('.')[0]!) && !NOT_VERSION_MATRIX.has(excluded.get(column) ?? ''))
    .map(column => column.split('.')[0]!))].sort();
}

function unlisted(raw: Database.Database): string[] {
  const checked = checkedColumns();
  const excluded = excludedColumns();
  return candidateColumns(raw).filter(column => !checked.has(column) && !excluded.has(column));
}

beforeAll(() => {
  testDb = createTestD1();
});

describe('画像を持ち得る列の台帳', () => {
  it('候補の列はすべて、確かめる一覧か理由つきの対象外に入っている', () => {
    expect(unlisted(testDb.raw)).toEqual([]);
  });

  it('列を足すと、どちらにも入れるまで赤くなる（見張りが効いている）', () => {
    const scratch = createTestD1();
    scratch.raw.exec('ALTER TABLE events ADD COLUMN banner_image_url TEXT; CREATE TABLE future_cards (id TEXT PRIMARY KEY, body_json TEXT, sort INTEGER)');
    expect(unlisted(scratch.raw)).toEqual(['events.banner_image_url', 'future_cards.body_json']);
    scratch.raw.close();
  });

  it('版を持つ表は、今・固定・予約・送信待ちの4つと外す版の理由を全部埋めている', () => {
    const tables = versionTablesWithMedia(testDb.raw);
    expect(Object.keys(ledger.versions).sort()).toEqual(tables);
    for (const [table, row] of Object.entries(ledger.versions)) {
      for (const key of ['current', 'pinned', 'reserved', 'pending', 'outside'] as const) {
        expect(row[key]?.trim().length, `${table}.${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('版を持つ表を足すと、4つを埋めるまで赤くなる（見張りが効いている）', () => {
    const scratch = createTestD1();
    scratch.raw.exec('CREATE TABLE coupon_card_versions (id TEXT PRIMARY KEY, card_json TEXT)');
    expect(versionTablesWithMedia(scratch.raw)).toContain('coupon_card_versions');
    expect(Object.keys(ledger.versions)).not.toContain('coupon_card_versions');
    scratch.raw.close();
  });

  it('同じ列を確かめる一覧と対象外の両方に書かない', () => {
    const checked = checkedColumns();
    expect([...excludedColumns().keys()].filter(column => checked.has(column))).toEqual([]);
  });

  it('対象外の理由はどれも説明があり、DB に無い列を残さない', () => {
    const candidates = new Set(candidateColumns(testDb.raw));
    const stale: string[] = [];
    for (const [column, reason] of excludedColumns()) {
      expect(ledger.reasons[reason], `${column} の理由 ${reason}`).toBeTruthy();
      if (!candidates.has(column)) stale.push(column);
    }
    expect(stale).toEqual([]);
  });

  it('確かめる一覧の列はどれも DB にある', () => {
    const missing = [...checkedColumns()].filter(column => {
      const [table, name] = column.split('.');
      return !(testDb.raw.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).some(row => row.name === name);
    });
    expect(missing).toEqual([]);
  });

  it('補修走査が見る列は、確かめる一覧にも入っている', () => {
    const checked = checkedColumns();
    const derived: Record<string, string> = { 'forms.published_layout': 'form_versions.layout' };
    const missing = MEDIA_USAGE_SCAN_COLUMNS.flatMap(({ table, columns }) => columns.map(column => derived[`${table}.${column}`] ?? `${table}.${column}`))
      .filter(column => !checked.has(column));
    expect(missing).toEqual([]);
  });

  it.each([true, false])('確かめる問い合わせが DB の形で通る（台帳の列も見る: %s）', async includeCovered => {
    const found = await findMediaReferences(testDb.db, { tokens: ['media/acc/none.png'], mediaId: 'none', accountId: 'acc', includeCovered });
    expect(found).toEqual({ usages: [], skippedTables: [] });
  });

  it('理由の補足は対象外の列にだけ付き、中身がある', () => {
    const excluded = excludedColumns();
    for (const [column, note] of Object.entries(ledger.notes ?? {})) {
      expect(excluded.has(column), column).toBe(true);
      expect(note.trim().length, column).toBeGreaterThan(0);
    }
  });

  it('まだ確かめていない列は増やさない', () => {
    const unreviewed = [...excludedColumns()].filter(([, reason]) => reason === 'unreviewed').map(([column]) => column);
    expect(unreviewed).toEqual([]);
  });
});
