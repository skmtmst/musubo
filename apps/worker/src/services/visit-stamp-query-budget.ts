import {stampReadSource} from './visit-stamp-read-scope.js';
/**
 * 来店スタンプの自動処理が1回の起動で使う D1 の問い合わせ回数を数え、決めた回数で区切る。
 * Cloudflare の上限は1回の起動あたりの問い合わせ回数で、db.batch() は1回と数える
 * （https://developers.cloudflare.com/d1/platform/limits/ 、Workers Paid は既定 10,000 回）。
 */
const budgets = new WeakMap<object, StampQueryBudget>();

export interface StampQueryBudget {
  readonly limit: number;
  used: number;
}

/** 数えながら同じ D1 を使う入口を返す。batch は元の文に戻してから渡す。 */
export function withStampQueryBudget(source: D1Database, limit: number): { db: D1Database; budget: StampQueryBudget } {
  const budget: StampQueryBudget = { limit, used: 0 };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const statement = (inner: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(inner, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key === 'bind') return (...args: unknown[]) => statement(value.apply(target, args));
        if (key === 'first' || key === 'all' || key === 'run' || key === 'raw') {
          return (...args: unknown[]) => { budget.used += 1; return value.apply(target, args); };
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    originals.set(proxy, inner);
    return proxy;
  };
  const db = new Proxy(source, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => statement(target.prepare(sql));
      if (key === 'batch') {
        return (items: D1PreparedStatement[]) => { budget.used += 1; return target.batch(items.map(s => originals.get(s) ?? s)); };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  budgets.set(db, budget);
  return { db, budget };
}

/** 区切りの無い入口（店の操作・お客さまの画面）は上限なしとして扱う。 */
export function stampQueryBudgetLeft(db: D1Database): number {
  const budget = budgets.get(stampReadSource(db));
  return budget ? budget.limit - budget.used : Number.POSITIVE_INFINITY;
}
