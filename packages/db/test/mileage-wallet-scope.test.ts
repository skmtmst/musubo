/**
 * 財布の数え方を1つの式（walletRowScopeSql）にそろえたことを見る。
 * 本人の印がある台帳の行はその本人の財布にだけ入り、本人の印が無い行だけを友だちで拾う。
 * 友だちを別の本人へ結び替えても、前の本人と結ばれている間に得たマイルは前の本人に残り、
 * 画面の残高・管理の一覧と合計・通知の {balance}・取消の残高の確かめが、使える山と同じ人で数える。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLotWorld, EXPIRED } from './mileage-lot-fixture.js';
import { getMileageFriendsV6 } from '../src/mileage/admin-operations.js';
import { getMileageAvailableBalance } from '../src/mileage/grants-beneficiaries.js';
import { getMileageHistoryForFriend, postMileageAdjustment } from '../src/mileage/index.js';
import { MileageV6Error } from '../src/mileage/admin-operations.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');

/** 本人1に見本の友だちと fa-2、本人2に三人目の友だちを結んだ場。 */
async function world() {
  const w = createLotWorld();
  w.sqlite.exec(`INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-3', 'UA3', '三人目の友だち', 'user-2', 'acc-a')`);
  await w.link('fa-2', 'user-1');
  return w;
}

async function adminTotal(w: Awaited<ReturnType<typeof world>>) {
  const list = await getMileageFriendsV6(w.db, { lineAccountId: 'acc-a', visibleAccountIds: ['acc-a'], search: '', limit: 50, offset: 0 });
  return list.summary.available;
}

describe('財布の数え方は1か所の式だけ', () => {
  it('台帳の行を財布に入れる条件を、wallet.ts の外で手で書いていない', () => {
    const copies = [
      /beneficiary_friend_id\s+IN\s*\(/,
      /beneficiary_user_id\s*=\s*\?\s+OR\s+beneficiary_friend_id\s*=\s*\?/,
      /\?\s+IS\s+NULL\s+AND\s+(\w+\.)?beneficiary_friend_id\s*=/,
      /user_id\s+IS\s+NULL\s+AND\s+\w+\.beneficiary_friend_id\s*=/,
      /GROUP BY \w+\.beneficiary_friend_id/,
      /WHERE \w+\.beneficiary_friend_id = \? AND \w+\.status/,
    ];
    // 財布ではない数え方と、自動で動く判定で本線のまま据え置く所。ここに理由を書いた所だけを外す。
    const kept: Array<{ file: string; copy: RegExp; reason: string }> = [
      {
        file: join('apps', 'worker', 'src', 'services', 'member-ranks.ts'),
        copy: /GROUP BY \w+\.beneficiary_friend_id/,
        reason: '会員ランクの点は財布ではなく、友だちごとに得たマイルで数える（数え方を変えるかはオーナーと別に決める）',
      },
      {
        file: join('packages', 'db', 'src', 'mileage', 'grants-apply.ts'),
        copy: /\?\s+IS\s+NULL\s+AND\s+(\w+\.)?beneficiary_friend_id\s*=/,
        reason: '1日の付与の上限の数え方は自動で付けるかを決めるので、本線のまま据え置く（変えるかはオーナーと別に決める）',
      },
      {
        file: join('packages', 'db', 'src', 'mileage', 'grants-beneficiaries.ts'),
        copy: /\?\s+IS\s+NULL\s+AND\s+(\w+\.)?beneficiary_friend_id\s*=/,
        reason: '取消の出来事で自動で取り消す付与の選び方は、本線のまま据え置く（変えるかはオーナーと別に決める）',
      },
      {
        file: join('packages', 'db', 'src', 'mileage', 'conversion-decision.ts'),
        copy: /beneficiary_friend_id\s+IN\s*\(/,
        reason: 'スタッフが手で取り消した分を自動で付け直さないかの見分けは、本線のまま据え置く（変えるかはオーナーと別に決める）',
      },
    ];
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) { walk(path); continue; }
        if (!name.endsWith('.ts') || name.endsWith('.test.ts') || path.endsWith(join('mileage', 'wallet.ts'))) continue;
        const text = readFileSync(path, 'utf8');
        const file = relative(ROOT, path);
        for (const copy of copies) {
          if (!copy.test(text)) continue;
          if (kept.some((item) => item.file === file && String(item.copy) === String(copy))) continue;
          found.push(`${file}: ${copy}`);
        }
      }
    };
    walk(join(ROOT, 'packages', 'db', 'src'));
    walk(join(ROOT, 'apps', 'worker', 'src'));
    expect(found).toEqual([]);
    for (const item of kept) {
      expect(item.reason.length).toBeGreaterThan(0);
      expect(item.copy.test(readFileSync(join(ROOT, item.file), 'utf8'))).toBe(true);
    }
  });
});

describe('友だちを別の本人へ結び替えた後の数え方', () => {
  it('前の本人の時に得たマイルは前の本人に残り、画面・一覧の合計・通知の残高・明細が二重にも消えもしない', async () => {
    const w = await world();
    await w.grantTo('fa-2', 50, 1);
    await w.link('fa-2', 'user-2');
    expect([await w.display('fa-1'), w.usable('fa-1')]).toEqual([50, 50]);
    expect([await w.display('fa-2'), w.usable('fa-2')]).toEqual([0, 0]);
    expect([await w.display('fa-3'), w.usable('fa-3')]).toEqual([0, 0]);
    expect(await adminTotal(w)).toBe(50);
    expect(await getMileageAvailableBalance(w.db, { userId: 'user-1', friendId: 'fa-1' })).toBe(50);
    expect(await getMileageAvailableBalance(w.db, { userId: 'user-2', friendId: 'fa-2' })).toBe(0);
    expect((await getMileageHistoryForFriend(w.db, 'fa-2')).length).toBe(0);
    expect((await getMileageHistoryForFriend(w.db, 'fa-1')).map((item) => item.amount)).toContain(50);
  });

  it('期限切れの山も前の本人の物のまま数え、結び替えた先の本人に「期限切れで使えない分」を作らない', async () => {
    const w = await world();
    await w.grantTo('fa-2', 40, 1, EXPIRED);
    await w.grantTo('fa-2', 30, 2);
    await w.link('fa-2', 'user-2');
    expect([await w.display('fa-1'), w.usable('fa-1')]).toEqual([30, 30]);
    expect([await w.display('fa-3'), w.usable('fa-3')]).toEqual([0, 0]);
    expect(await adminTotal(w)).toBe(30);
  });

  it('往復して結び替えても、前の本人の時の分は前の本人、後の本人の時の分は後の本人に残る', async () => {
    const w = await world();
    await w.grantTo('fa-2', 50, 1);
    await w.link('fa-2', 'user-2');
    await w.grantTo('fa-2', 20, 2);
    await w.link('fa-2', 'user-1');
    expect([await w.display('fa-1'), w.usable('fa-1')]).toEqual([50, 50]);
    expect([await w.display('fa-3'), w.usable('fa-3')]).toEqual([20, 20]);
    expect(await adminTotal(w)).toBe(70);
  });

  it('山の無い友だち宛ての行は、結び替えの時に前の本人の物と書き、前の本人の残高の見え方を変えない', async () => {
    const w = await world();
    const legacy = await w.grantTo('fa-2', 40, 1);
    w.sqlite.prepare('DELETE FROM mileage_grant_lots WHERE ledger_entry_id = ?').run(legacy.id);
    w.sqlite.prepare('UPDATE mileage_ledger SET beneficiary_user_id = NULL WHERE id = ?').run(legacy.id);
    const before = await w.display('fa-1');
    await w.link('fa-2', 'user-2');
    expect(w.sqlite.prepare('SELECT beneficiary_user_id AS u FROM mileage_ledger WHERE id = ?').get(legacy.id)).toEqual({ u: 'user-1' });
    expect(await w.display('fa-1')).toBe(before);
    expect(await w.display('fa-3')).toBe(0);
  });

  it('まだ誰とも結ばれていない友だちを初めて結ぶ時は、全部をその本人へ移す', async () => {
    const w = createLotWorld();
    await w.grantTo('fa-2', 30, 1);
    const pending = await w.pendingFor('fa-2', 20);
    await w.link('fa-2', 'user-2');
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE beneficiary_friend_id = 'fa-2' AND beneficiary_user_id IS NOT 'user-2'`)).toBe(0);
    await w.confirm(pending.id);
    expect([await w.display('fa-2'), w.usable('fa-2')]).toEqual([50, 50]);
  });

  it('台帳と山が昔の結び直しで分かれた行は動かさず、画面の残高は台帳の本人の物のまま', async () => {
    const w = await world();
    const split = await w.grantTo('fa-2', 60, 1);
    // 台帳は本人2、山は本人1（昔の結び直しで分かれた行）。
    w.sqlite.prepare(`UPDATE friends SET user_id = 'user-2' WHERE id = 'fa-2'`).run();
    w.sqlite.prepare(`UPDATE mileage_ledger SET beneficiary_user_id = 'user-2' WHERE id = ?`).run(split.id);
    const shown = [await w.display('fa-1'), await w.display('fa-3')];
    await w.link('fa-2', 'user-1');
    expect(w.sqlite.prepare('SELECT beneficiary_user_id AS u FROM mileage_ledger WHERE id = ?').get(split.id)).toEqual({ u: 'user-2' });
    expect([await w.display('fa-1'), await w.display('fa-3')]).toEqual(shown);
  });
});

describe('結び替えの後の利用可能分の取消', () => {
  it('ほかの人の残高を借りて、前の本人の残高を0未満にしない', async () => {
    const w = await world();
    const grant = await w.grantTo('fa-2', 50, 1);
    await w.redeemAs('fa-2', 50);
    await w.link('fa-2', 'user-2');
    await w.grantTo('fa-2', 50, 2);
    await expect(w.revoke(grant.id)).rejects.toBeInstanceOf(MileageV6Error);
    expect([await w.display('fa-1'), w.usable('fa-1')]).toEqual([0, 0]);
    expect([await w.display('fa-3'), w.usable('fa-3')]).toEqual([50, 50]);
    expect(w.uncovered()).toBe(0);
  });

  it('前の本人の残高で足りれば取り消せ、逆向きの行は前の本人に付く', async () => {
    const w = await world();
    const grant = await w.grantTo('fa-2', 50, 1);
    await w.link('fa-2', 'user-2');
    await w.grantTo('fa-2', 30, 2);
    await w.revoke(grant.id);
    expect(w.sqlite.prepare(`SELECT beneficiary_user_id AS u FROM mileage_ledger WHERE reverses_entry_id = ?`).get(grant.id)).toEqual({ u: 'user-1' });
    expect([await w.display('fa-1'), w.usable('fa-1')]).toEqual([0, 0]);
    expect([await w.display('fa-3'), w.usable('fa-3')]).toEqual([30, 30]);
  });
});

describe('手の減算の再送で、使える内訳の減らし忘れを取り直す時', () => {
  it('同じ友だちに付いたほかの本人の行を残高に足さず、画面の残高と使える山をそろえる', async () => {
    const w = await world();
    const grant = await w.grantTo('fa-1', 100, 1);
    const input = {
      friendId: 'fa-1', amount: -50, reason: '手の調整', reasonCategory: 'grant_correction', idempotencyKey: 'adj-resend',
      executedByStaffId: 'staff-1', executedByStaffName: '担当者', lineAccountId: 'acc-a',
    };
    await postMileageAdjustment(w.db, input);
    // 減算の台帳は書けたが、内訳の減らしが残っていない形（途中で止まった時）にする。
    w.sqlite.prepare(`UPDATE mileage_grant_lots SET remaining_amount = 100, status = 'available' WHERE ledger_entry_id = ?`).run(grant.id);
    w.sqlite.prepare(`UPDATE mileage_ledger SET metadata = json_remove(metadata, '$.lotConsumed') WHERE idempotency_key = 'adj-resend'`).run();
    // 同じ友だちに付いた、ほかの本人（本人2）の行。本人1の残高ではない。
    w.sqlite.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, amount, status,
        source, reason, idempotency_key, occurred_at, created_at)
      VALUES ('other-person', 'default', 'user-2', 'fa-1', 'adjustment', 50, 'available', 'test', 'ほかの本人', 'test:other-person',
        '2026-09-10T00:00:00.000+09:00', '2026-09-10T00:00:00.000+09:00')`).run();
    await postMileageAdjustment(w.db, input);
    expect([await w.display('fa-1'), w.usable('fa-1')]).toEqual([50, 50]);
  });
});
