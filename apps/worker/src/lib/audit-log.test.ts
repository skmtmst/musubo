import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { auditLog, buildAuditLogStatement, markAuditRecorded } from './audit-log.js';

/**
 * お金が動く操作の記録。
 * 見たいのは「誰が・いつ・何に・何をしたか」が残ること、
 * そして値や個人情報が混ざらないこと。
 */

async function emit(staff: { id: string; role: 'owner' | 'admin' | 'staff' } | null) {
  const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const bound: unknown[][] = [];
  const db = { prepare: () => ({ bind: (...args: unknown[]) => ({ run: async () => { bound.push(args); } }) }) };
  const app = new Hono<Env>();
  app.get('/x', (c) => {
    if (staff) c.set('staff', { ...staff, name: 'N', readOnly: false });
    auditLog(c, 'mileage.rule.update', { kind: 'mileage_rule', id: 'rule-1' });
    return c.json({ ok: true });
  });
  await app.request('/x', {}, { DB: db } as unknown as Env['Bindings']);
  await new Promise(resolve => setTimeout(resolve, 0));
  const line = spy.mock.calls.at(-1)?.[0] as string;
  return { entry: JSON.parse(line) as Record<string, unknown>, ledger: bound[0] };
}

afterEach(() => vi.restoreAllMocks());

describe('auditLog', () => {
  it('誰が・何を・いつ を残す', async () => {
    const { entry, ledger } = await emit({ id: 'staff-9', role: 'admin' });
    expect(entry).toEqual({ code: 'audit.recorded', timestamp: expect.any(String), level: 'info', requestId: null, invocationId: null, source: 'background' });
    expect(ledger[8]).toBe('mileage.rule.update');
    expect(ledger[6]).toBe('staff-9');
    expect(ledger[7]).toBe('admin');
    expect(ledger[9]).toBe('mileage_rule');
    expect(ledger[10]).toBe('rule-1');
    expect(typeof ledger[20]).toBe('string');
  });

  it('値や個人情報は残さない', async () => {
    const { entry } = await emit({ id: 'staff-9', role: 'admin' });
    // 記録するキーを固定しておく。増やすときは意識的に増やす。
    expect(Object.keys(entry).sort()).toEqual(
      ['code', 'timestamp', 'level', 'requestId', 'invocationId', 'source'].sort(),
    );
    // 名前は入れない（個人情報をログへ流さない）
    expect(JSON.stringify(entry)).not.toContain('N');
  });

  it('認証情報が無くても落ちない', async () => {
    const { entry, ledger } = await emit(null);
    expect(entry).toEqual({ code: 'audit.recorded', timestamp: expect.any(String), level: 'info', requestId: null, invocationId: null, source: 'background' });
    expect(ledger[6]).toBeNull();
    expect(ledger[7]).toBe('unknown');
  });

  it('media.download は成功・拒否と対象アカウントを書き手へ渡す', async () => {
    const bound: unknown[][] = [];
    const fakeDb = {
      prepare: () => ({
        bind: (...args: unknown[]) => ({
          run: async () => {
            bound.push(args);
          },
        }),
      }),
    };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const app = new Hono<Env>();
    app.get('/x', (c) => {
      c.set('staff', { id: 'staff-1', name: 'N', role: 'staff', readOnly: false });
      auditLog(c, 'media.download', { kind: 'media', id: 'md-1' }, { result: 'denied', lineAccountId: 'account-1' });
      return c.json({ ok: true });
    });
    await app.request('/x', {}, { DB: fakeDb } as unknown as Env['Bindings']);
    // 書き込みは waitUntil 任せなので、1手待ってから見る。
    await new Promise((resolve) => setTimeout(resolve, 0));
    // bind の並び: id, sourceKind, sourceId, tenantId, lineAccountId, category,
    // actorPrincipalId, actorRole, action, targetKind, targetId, result, ...
    expect(bound).toHaveLength(1);
    const row = bound[0] as unknown[];
    expect(row[4]).toBe('account-1');
    expect(row[8]).toBe('media.download');
    expect(row[10]).toBe('md-1');
    expect(row[11]).toBe('denied');
    // URLや秘密値は残さない。残るのは誰が・何に・何をしたかだけ。
    expect(JSON.stringify(row)).not.toContain('http');
    spy.mockRestore();
  });

  it('buildAuditLogStatement はバッチ用の監査INSERT文を組み立て、markAuditRecorded で重複記録を防ぐ', async () => {
    const preparedSql: string[] = [];
    const bound: unknown[][] = [];
    const fakeDb = {
      prepare: (sql: string) => {
        preparedSql.push(sql);
        return {
          bind: (...args: unknown[]) => ({
            run: async () => {
              bound.push(args);
              return { success: true, meta: { changes: 1 } };
            },
          }),
        };
      },
    };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const app = new Hono<Env>();
    let recordedFlag = false;
    app.delete('/x', async (c) => {
      c.set('staff', { id: 'staff-2', name: '秘密の担当者名', role: 'owner', readOnly: false });
      const stmt = buildAuditLogStatement(
        c,
        'nen.column.delete',
        { kind: 'nen_column', id: 'col-1' },
        {
          lineAccountId: 'account-1',
          guard: { sql: 'EXISTS (SELECT 1 FROM nen_columns WHERE id = ?)', params: ['col-1'] },
        },
      );
      expect(stmt).not.toBeNull();
      await stmt!.run();
      markAuditRecorded(c);
      recordedFlag = Boolean(c.get('auditRecorded'));
      return c.json({ ok: true });
    });
    await app.request('/x', { method: 'DELETE' }, { DB: fakeDb } as unknown as Env['Bindings']);
    expect(recordedFlag).toBe(true);
    expect(preparedSql[0]).toContain('WHERE EXISTS (SELECT 1 FROM nen_columns WHERE id = ?)');
    expect(bound).toHaveLength(1);
    const row = bound[0] as unknown[];
    expect(row[4]).toBe('account-1');
    expect(row[6]).toBe('staff-2');
    expect(row[8]).toBe('nen.column.delete');
    expect(row[9]).toBe('nen_column');
    expect(row[10]).toBe('col-1');
    expect(row[11]).toBe('success');
    expect(row.at(-1)).toBe('col-1');
    expect(JSON.stringify([row, spy.mock.calls])).not.toContain('秘密の担当者名');
    spy.mockRestore();
  });

  it('監査のDB書込みが失敗したときは例外を投げず固定コードのログだけを残す', async () => {
    const failingDb = {
      prepare: () => ({
        bind: () => ({
          run: async () => {
            throw new Error('D1 failure: 山田太郎 secret-token-123');
          },
        }),
      }),
    };
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = new Hono<Env>();
    app.delete('/x', (c) => {
      c.set('staff', { id: 'staff-3', name: '秘密の担当者名', role: 'owner', readOnly: false });
      auditLog(c, 'nen.column.delete', { kind: 'nen_column', id: 'col-9' }, { result: 'failed', lineAccountId: 'account-1' });
      return c.json({ ok: true });
    });
    const res = await app.request('/x', { method: 'DELETE' }, { DB: failingDb } as unknown as Env['Bindings']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(res.status).toBe(200);
    expect(errSpy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(errSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(entry).toEqual({
      code: 'audit_log.write_failed',
      timestamp: expect.any(String),
      level: 'error',
      requestId: null,
      invocationId: null,
      source: 'background',
    });
    expect(JSON.stringify(errSpy.mock.calls)).not.toMatch(/山田太郎|secret-token-123|秘密の担当者名|col-9/);
    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});
