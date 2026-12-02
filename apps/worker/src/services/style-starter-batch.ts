/** 見本一覧に必要な独立した読み取りを、同じ段階ごとにまとめる。 */
export function starterReadBatch(db: D1Database): D1Database {
  type Pending = {
    statement: D1PreparedStatement;
    first: boolean;
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
  };
  let pending: Pending[] = [];
  let scheduled = false;

  function enqueue(statement: D1PreparedStatement, first: boolean) {
    return new Promise<unknown>((resolve, reject) => {
      pending.push({ statement, first, resolve, reject });
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(async () => {
        const group = pending;
        pending = [];
        scheduled = false;
        try {
          const results = await db.batch(group.map(item => item.statement));
          group.forEach((item, index) => item.resolve(item.first ? results[index].results[0] ?? null : results[index]));
        } catch (error) {
          group.forEach(item => item.reject(error));
        }
      });
    });
  }

  function statement(query: D1PreparedStatement): D1PreparedStatement {
    return new Proxy(query, {
      get(target, property) {
        if (property === 'bind') return (...values: unknown[]) => statement(target.bind(...values));
        if (property === 'first') return () => enqueue(target, true);
        if (property === 'all') return () => enqueue(target, false);
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  return new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') return (sql: string) => statement(target.prepare(sql));
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
