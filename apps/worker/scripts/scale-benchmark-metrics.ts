import { execFileSync } from 'node:child_process';
import path from 'node:path';

export type Recorded = { sql: string; args: unknown[]; rowsRead: number | null };
export type Profile = { statements: Recorded[]; roundTrips: number; complete: boolean };
export type TimingVerdict = 'ok' | 'warn' | 'fail';

export type TimingEvaluation = {
  medianMs: number;
  overCount: number;
  maxMs: number;
  overValues: number[];
  verdict: TimingVerdict;
};

export type Probe = { key: string; label: string; screen: string; path: string; slow?: boolean };

export type ProbeResult = Probe & {
  status: number;
  warmupStatus: number;
  runStatuses: number[];
  profileStatus: number;
  medianMs: number;
  runsMs: number[];
  rows: number | null;
  warmupRows: number | null;
  runRows: Array<number | null>;
  profileRows: number | null;
  responseOk: boolean;
  queries: number;
  roundTrips: number;
  rowsRead: number;
  metricsComplete: boolean;
  timeStatus: TimingVerdict;
  overThreshold: boolean;
  scans: string[];
  heaviest: Array<{ rowsRead: number | null; sql: string; plan: string[] }>;
};

export type SummaryMeta = {
  seed: number;
  now: string;
  runs: number;
  thresholdMs: number;
  slowControl: boolean;
  commitSha: string | null;
};

export function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * 応答時間の統一判定。
 * 中央値が上限超え、または上限超えが 2 回以上で不合格（fail）。
 * 上限超えが 1 回だけなら注意（warn）、0 回なら目安内（ok）。
 */
export function evaluateTiming(runsMs: number[], thresholdMs: number): TimingEvaluation {
  const valid = runsMs.length > 0 && runsMs.every(value => Number.isFinite(value) && value >= 0);
  if (!valid) {
    return { medianMs: Number.NaN, overCount: 0, maxMs: Number.NaN, overValues: [], verdict: 'fail' };
  }
  const medianMs = median(runsMs);
  const overValues = runsMs.filter(value => value > thresholdMs);
  const overCount = overValues.length;
  const maxMs = Math.max(...runsMs);
  const verdict: TimingVerdict = medianMs > thresholdMs || overCount >= 2 ? 'fail' : overCount === 1 ? 'warn' : 'ok';
  return { medianMs, overCount, maxMs, overValues, verdict };
}

/** JSON 本文から成否と一覧件数を取り出す。壊れた JSON や success:false は異常扱い。 */
export function parseProbePayload(body: string): { ok: boolean; rows: number | null } {
  try {
    const parsed = JSON.parse(body) as { success?: unknown; data?: unknown };
    if (!parsed || typeof parsed !== 'object') return { ok: false, rows: null };
    if ('success' in parsed && parsed.success !== true) return { ok: false, rows: null };
    const data = parsed.data as { items?: unknown[] } | unknown[] | undefined;
    const rows = Array.isArray(data) ? data.length : Array.isArray(data?.items) ? data.items.length : null;
    return { ok: true, rows };
  } catch {
    return { ok: false, rows: null };
  }
}

/** pnpm --filter 経由でも呼び出し元の作業ディレクトリ（INIT_CWD）基準で相対パスを解決する。 */
export function resolveOutputPath(
  target: string,
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): string {
  if (path.isAbsolute(target)) return target;
  const baseDir = env.INIT_CWD && env.INIT_CWD.trim() ? env.INIT_CWD : cwd;
  return path.resolve(baseDir, target);
}

const FULL_SHA = /^[0-9a-f]{40}$/i;

/** 計測対象の Git コミット SHA を取得する。取れない環境では null を返す。 */
export function detectCommitSha(
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): string | null {
  for (const key of ['SCALE_COMMIT_SHA', 'GITHUB_SHA'] as const) {
    const candidate = env[key]?.trim();
    if (candidate && FULL_SHA.test(candidate)) return candidate.toLowerCase();
  }
  try {
    const resolved = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return FULL_SHA.test(resolved) ? resolved.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * 口が投げた文と、D1 が数えた読んだ行（rows_read）を記録する D1。測る回とは別の1回だけで使う。
 * 計画は後で EXPLAIN QUERY PLAN を別に取る。書き込みの文は二度走らせない。
 */
export function recordingDb(db: D1Database, profile: Profile): D1Database {
  const original = new WeakMap<object, { statement: D1PreparedStatement; sql: string; args: unknown[] }>();
  const record = (sql: string, args: unknown[], result: unknown) => {
    const meta = (result as { meta?: { rows_read?: number } } | null)?.meta;
    const rowsRead = meta?.rows_read;
    const valid = typeof rowsRead === 'number' && Number.isSafeInteger(rowsRead) && rowsRead >= 0;
    profile.statements.push({ sql, args, rowsRead: valid ? rowsRead : null });
    if (!valid || !sql) profile.complete = false;
  };
  // batch は複数文でも1往復。計測用の行数取得と EXPLAIN は往復に含めない。
  const execute = async <T>(operation: () => Promise<T>): Promise<T> => {
    profile.roundTrips += 1;
    try {
      return await operation();
    } catch (error) {
      profile.complete = false;
      throw error;
    }
  };
  const isRead = (sql: string) => /^\s*(SELECT|WITH)/i.test(sql) && !/\b(INSERT|UPDATE|DELETE)\b/i.test(sql);
  const wrapStatement = (statement: D1PreparedStatement, sql: string, args: unknown[]): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, prop) {
        if (prop === 'bind') return (...next: unknown[]) => wrapStatement(target.bind(...next), sql, next);
        if (prop === 'all' || prop === 'run') {
          return (...rest: unknown[]) => execute(async () => {
            const result = await (target[prop] as (...input: unknown[]) => Promise<unknown>).apply(target, rest);
            record(sql, args, result);
            return result;
          });
        }
        if (prop === 'first' || prop === 'raw') {
          return (...rest: unknown[]) => execute(async () => {
            // first() と raw() は meta を返さない。読むだけの文は all() でもう一度読んで rows_read を取る。
            if (isRead(sql)) record(sql, args, await target.all());
            else record(sql, args, null);
            return (target[prop] as (...input: unknown[]) => Promise<unknown>).apply(target, rest);
          });
        }
        const valueOf = Reflect.get(target, prop, target);
        return typeof valueOf === 'function' ? valueOf.bind(target) : valueOf;
      },
    });
    original.set(proxy, { statement, sql, args });
    return proxy;
  };
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => wrapStatement(target.prepare(sql), sql, []);
      if (prop === 'batch') {
        return (statements: D1PreparedStatement[]) => execute(async () => {
          const unwrapped = statements.map(statement => original.get(statement));
          const results = await target.batch(statements.map((statement, index) => unwrapped[index]?.statement ?? statement));
          results.forEach((result, index) => record(unwrapped[index]?.sql ?? '', unwrapped[index]?.args ?? [], result));
          return results;
        });
      }
      const valueOf = Reflect.get(target, prop, target);
      if (typeof valueOf !== 'function') return valueOf;
      // 未計測の D1 API が増えたら関門で検知する。
      return (...args: unknown[]) => {
        profile.complete = false;
        return valueOf.apply(target, args);
      };
    },
  });
}

function verdictLabel(result: ProbeResult): string {
  if (result.status >= 400) return `応答 ${result.status}`;
  if (!result.responseOk) return '応答異常';
  if (!result.metricsComplete) return '欠測';
  if (result.timeStatus === 'fail') return '超えた';
  if (result.timeStatus === 'warn') return '注意';
  return '目安内';
}

export function formatSummaryTable(
  results: ProbeResult[],
  counts: Record<string, number>,
  seedMs: number,
  meta: SummaryMeta,
): string {
  const over = results.filter(result => result.overThreshold);
  const warnings = results.filter(result => !result.overThreshold && result.timeStatus === 'warn');
  const lines = [
    '## 大きいデータの速度（報告だけ）',
    '',
    `ローカル D1（Miniflare）に作り物のデータを入れて測った。種 ${meta.seed}・基準日時 ${meta.now}${meta.commitSha ? `・SHA ${meta.commitSha}` : ''}・各口 ${meta.runs} 回（中央値 ${meta.thresholdMs.toLocaleString()}ms 以下、${meta.thresholdMs.toLocaleString()}ms 超は 1 回まで注意／2 回以上で超えた）。${meta.slowControl ? '**対照（わざと遅くした回）**。' : ''}`,
    '',
    `入れた行：友だち ${counts.friends.toLocaleString()}・タグ ${counts.tags}・結び付き ${counts.friend_tags.toLocaleString()}・トーク ${counts.messages_log.toLocaleString()}・会話 ${counts.chats.toLocaleString()}・一斉配信 ${counts.broadcasts}（作成 ${(seedMs / 1000).toFixed(1)} 秒）`,
    '',
    over.length
      ? `**目安を超えた口：${over.length} 件**`
      : warnings.length
        ? `目安を超えた口はありません（注意：${warnings.length} 件）。`
        : '目安を超えた口はありません。',
    '',
    `| 画面 | 口 | 中央値 | ${meta.runs}回 | 返した行 | SQL | D1往復 | 読んだ行 | 判定 |`,
    '| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | --- |',
    ...results.map(result => `| ${result.screen} | ${result.label} | ${result.medianMs.toLocaleString()}ms | ${result.runsMs.join(' / ')} | ${result.rows ?? '-'} | ${result.queries} | ${result.roundTrips} | ${result.metricsComplete ? result.rowsRead.toLocaleString() : '欠測'} | ${verdictLabel(result)} |`),
  ];
  const screens = [...new Set(results.map(result => result.screen))];
  // 同じ画面の口は絞り方ちがいの別の開き方なので足さない。画面ごとに一番遅い口を出す。
  lines.push('', '画面ごとの一番遅い口：' + screens.map(screen => {
    const slowest = Math.max(...results.filter(result => result.screen === screen).map(result => result.medianMs));
    return `${screen} ${slowest.toLocaleString()}ms`;
  }).join('・'));
  if (warnings.length) {
    lines.push('', `### 注意（${meta.thresholdMs.toLocaleString()}ms 超え 1 回）`, '');
    for (const result of warnings) {
      const slowValues = result.runsMs.filter(value => value > meta.thresholdMs).map(value => `${value.toLocaleString()}ms`).join(' / ');
      lines.push(`- ${result.label}：超過 ${slowValues}（中央値 ${result.medianMs.toLocaleString()}ms・全${meta.runs}回 ${result.runsMs.join(' / ')}）`);
    }
  }
  if (over.length) {
    lines.push('', '### 超えた口の走査（索引を使っていない所）', '');
    for (const result of over) {
      lines.push(`- ${result.label}`);
      for (const scan of result.scans.length ? result.scans : ['（SCAN は見つからなかった）']) lines.push(`  - \`${scan}\``);
      for (const heavy of result.heaviest) lines.push(`  - 読んだ行 ${heavy.rowsRead?.toLocaleString() ?? '欠測'}：\`${heavy.sql.replaceAll('`', "'")}\``);
    }
  }
  return `${lines.join('\n')}\n`;
}
