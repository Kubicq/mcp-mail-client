import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { MIGRATIONS } from './schema.js';

export type Params = Record<string, unknown> | unknown[];
export type Row = Record<string, unknown>;

function toSql(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v as SQLInputValue;
}

/**
 * Thin wrapper over the built-in node:sqlite driver. Keeps the rest of the code independent of the
 * driver so it can be swapped (e.g. for better-sqlite3 inside Electron) by changing only this file.
 */
export class Database {
  private db: DatabaseSync;
  private txDepth = 0;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    const current = Number((this.get('PRAGMA user_version') as Row)['user_version'] ?? 0);
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.transaction(() => {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  private bind(params?: Params): SQLInputValue[] | [Record<string, SQLInputValue>] {
    if (!params) return [];
    if (Array.isArray(params)) return params.map(toSql);
    const out: Record<string, SQLInputValue> = {};
    for (const [k, v] of Object.entries(params)) out[k] = toSql(v);
    return [out];
  }

  private stmt(sql: string) {
    const s = this.db.prepare(sql);
    // Lets callers pass a whole domain object as named params; extra keys are ignored.
    s.setAllowUnknownNamedParameters(true);
    return s;
  }

  run(sql: string, params?: Params): { changes: number; lastInsertRowid: number } {
    const r = this.stmt(sql).run(...(this.bind(params) as SQLInputValue[]));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  get<T = Row>(sql: string, params?: Params): T | undefined {
    return this.stmt(sql).get(...(this.bind(params) as SQLInputValue[])) as T | undefined;
  }

  all<T = Row>(sql: string, params?: Params): T[] {
    return this.stmt(sql).all(...(this.bind(params) as SQLInputValue[])) as T[];
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** Synchronous, re-entrant transaction (nested calls use savepoints). */
  transaction<T>(fn: () => T): T {
    const sp = `sp${this.txDepth}`;
    this.db.exec(this.txDepth === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
    this.txDepth++;
    try {
      const result = fn();
      this.txDepth--;
      this.db.exec(this.txDepth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
      return result;
    } catch (e) {
      this.txDepth--;
      this.db.exec(this.txDepth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    }
  }

  close(): void {
    this.db.close();
  }
}
