/** 期間と店舗の回転率に必要な読み取りを、計算中だけまとめて再利用する。 */
export function rotationReadBatch(source: D1Database): D1Database {
  type Entry = { statements: D1PreparedStatement[]; resolve: (results: D1Result[]) => void; reject: (error: unknown) => void };
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const cached = new Map<string, Promise<unknown>>();
  let pending: Entry[] = [];
  let scheduled = false;
  function enqueue(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    if (!statements.length) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      pending.push({ statements, resolve, reject });
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(async () => {
        const group = pending;
        pending = [];
        scheduled = false;
        try {
          const statements = group.flatMap(entry => entry.statements);
          const results: D1Result[] = [];
          for (let offset = 0; offset < statements.length; offset += 80)
            results.push(...await source.batch(statements.slice(offset, offset + 80)));
          let offset = 0;
          for (const entry of group) {
            entry.resolve(results.slice(offset, offset + entry.statements.length));
            offset += entry.statements.length;
          }
        } catch (error) { for (const entry of group) entry.reject(error); }
      });
    });
  }
  function wrap(sql: string, statement: D1PreparedStatement, values: unknown[]): D1PreparedStatement {
    const proxy = new Proxy(statement, { get(target, key) {
      if (key === 'bind') return (...args: unknown[]) => wrap(sql, target.bind(...args), args);
      if (key === 'all' || key === 'first') return () => {
        const cacheKey = JSON.stringify([sql, values, key]);
        let result = cached.get(cacheKey);
        if (!result) {
          result = enqueue([target]).then(rows => key === 'first' ? rows[0]!.results[0] ?? null : rows[0]);
          cached.set(cacheKey, result);
          result.catch(() => cached.delete(cacheKey));
        }
        return result.then(value => structuredClone(value));
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    originals.set(proxy, statement);
    return proxy;
  }
  return new Proxy(source, { get(target, key) {
    if (key === 'prepare') return (sql: string) => wrap(sql, target.prepare(sql), []);
    if (key === 'batch') return (items: D1PreparedStatement[]) => enqueue(items.map(item => originals.get(item) ?? item));
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
