import { DatabaseSync } from 'node:sqlite';

// Run the production SQL and transaction against a private, in-memory database.
export function quotaMock(DailyQuota, env) {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: {
      exec(sql, ...args) {
        const rows = db.prepare(sql).all(...args);
        return { toArray: () => rows };
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        const value = fn();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const object = new DailyQuota({ storage }, env);
  return {
    idFromName: name => name,
    get(name) {
      if (name !== 'daily') throw new Error('Unexpected quota object');
      return { fetch: (url, options) => object.fetch(new Request(url, options)) };
    },
    db,
  };
}
