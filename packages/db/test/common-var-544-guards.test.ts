import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  COMMON_VARS_LIST_LIMIT,
  CommonVarFolderError,
  countCommonVars,
  createCommonVar,
  getCommonVarById,
  getCommonVars,
  updateCommonVar,
} from '../src/common-vars/index.js';
import { asD1 } from './d1-test-helper.js';

describe('共通情報は存在する同種のフォルダだけに作成・更新できる', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
    sqlite.exec(`
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
      VALUES ('account-1', 'channel-1', '本店', 'token', 'secret');
      INSERT INTO folders (id, kind, name)
      VALUES ('folder-ok', 'common_var', '共通'),
             ('folder-other', 'template', '別画面');
    `);
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it('存在しないフォルダ・別種別のフォルダでは作れない', async () => {
    await expect(createCommonVar(db, {
      lineAccountId: 'account-1', name: '営業時間', varKey: 'shop_hours', folderId: 'missing',
    })).rejects.toBeInstanceOf(CommonVarFolderError);
    await expect(createCommonVar(db, {
      lineAccountId: 'account-1', name: '営業時間', varKey: 'shop_hours', folderId: 'folder-other',
    })).rejects.toBeInstanceOf(CommonVarFolderError);
  });

  it('共通情報のフォルダなら作れて、更新時のすり替えも止める', async () => {
    const created = await createCommonVar(db, {
      lineAccountId: 'account-1', name: '営業時間', varKey: 'shop_hours', folderId: 'folder-ok',
    });
    expect(created.folder_id).toBe('folder-ok');
    await expect(updateCommonVar(db, created.id, 'account-1', { folderId: 'folder-other', changeReason: '整理' }))
      .rejects.toBeInstanceOf(CommonVarFolderError);
    const ungrouped = await updateCommonVar(db, created.id, 'account-1', { folderId: null, changeReason: '整理' });
    expect(ungrouped?.folder_id).toBeNull();
    expect((await getCommonVarById(db, created.id, 'account-1'))?.folder_id).toBeNull();
  });
});

describe('共通情報の一覧は件数を制限しても総数を返す', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
    sqlite.exec(`
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
      VALUES ('account-1', 'channel-1', '本店', 'token', 'secret');
    `);
    const insert = sqlite.prepare(`
      INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
      VALUES (?, 'account-1', ?, ?, 'text', '', 1)
    `);
    sqlite.transaction(() => {
      for (let index = 0; index < COMMON_VARS_LIST_LIMIT + 5; index += 1) {
        insert.run(`v-${index}`, `項目${String(index).padStart(3, '0')}`, `key_${index}`);
      }
    })();
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it('上限を超えても総件数を返し、一覧は上限で切る', async () => {
    expect(await countCommonVars(db, { lineAccountId: 'account-1' })).toBe(COMMON_VARS_LIST_LIMIT + 5);
    const items = await getCommonVars(db, { lineAccountId: 'account-1' });
    expect(items).toHaveLength(COMMON_VARS_LIST_LIMIT);
    const few = await getCommonVars(db, { lineAccountId: 'account-1', limit: 3 });
    expect(few).toHaveLength(3);
  });

  it('offset を指定すると200件目以降の残りも順序どおり重複なく取得できる', async () => {
    const firstPage = await getCommonVars(db, { lineAccountId: 'account-1' });
    const secondPage = await getCommonVars(db, {
      lineAccountId: 'account-1',
      offset: COMMON_VARS_LIST_LIMIT,
    });
    expect(firstPage).toHaveLength(COMMON_VARS_LIST_LIMIT);
    expect(secondPage).toHaveLength(5);
    const ids = new Set([...firstPage, ...secondPage].map((item) => item.id));
    expect(ids.size).toBe(COMMON_VARS_LIST_LIMIT + 5);
    expect(secondPage.map((item) => item.name)).toEqual([
      '項目200',
      '項目201',
      '項目202',
      '項目203',
      '項目204',
    ]);
  });

  it('after（最後の行の名前＋ID）で続きを取ると、途中で先頭行が削除・追加されても抜けや重なりが起きない', async () => {
    const firstPage = await getCommonVars(db, {
      lineAccountId: 'account-1',
      includeExtraForHasMore: true,
    });
    expect(firstPage).toHaveLength(COMMON_VARS_LIST_LIMIT + 1);
    const page1Items = firstPage.slice(0, COMMON_VARS_LIST_LIMIT);
    const last = page1Items.at(-1)!;

    // 1ページ目取得直後に先頭行が削除され、さらに先頭より前に新規行が追加されても境界キーなら201件目（項目200）を飛ばさない
    sqlite.prepare(`DELETE FROM common_vars WHERE id = 'v-0'`).run();
    sqlite
      .prepare(
        `INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
         VALUES ('v-new-head', 'account-1', '000_新規先頭', 'key_new_head', 'text', '', 1)`,
      )
      .run();

    const secondPage = await getCommonVars(db, {
      lineAccountId: 'account-1',
      after: { name: last.name, id: last.id },
      includeExtraForHasMore: true,
    });
    expect(secondPage.map((item) => item.name)).toEqual([
      '項目200',
      '項目201',
      '項目202',
      '項目203',
      '項目204',
    ]);
  });
});
