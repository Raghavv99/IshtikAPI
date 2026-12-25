import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database, D1Result } from "@cloudflare/workers-types";
import { HttpError } from "@/lib/http";

export type SqlValue = string | number | boolean | null | ArrayBuffer | ArrayBufferView;
export type SqlStatement = { sql: string; params?: SqlValue[] };

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT,
    encrypted_key TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS aliases (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    target_model TEXT NOT NULL,
    fallback_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
    fallback_model TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active',
    rate_limit INTEGER,
    spend_limit REAL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS key_model_aliases (
    api_key_id TEXT PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
    alias_id TEXT NOT NULL REFERENCES aliases(id) ON DELETE CASCADE,
    model_name TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rate_windows (
    api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
    window_start TEXT NOT NULL,
    request_count INTEGER NOT NULL,
    PRIMARY KEY(api_key_id, window_start)
  )`,
  `CREATE TABLE IF NOT EXISTS usage_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
    alias TEXT NOT NULL,
    target_model TEXT NOT NULL,
    provider TEXT NOT NULL,
    status INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost REAL NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS usage_user_created ON usage_logs(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS usage_key_created ON usage_logs(api_key_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS sessions_user_expires ON sessions(user_id, expires_at)`,
  `CREATE INDEX IF NOT EXISTS providers_user_id ON providers(user_id)`,
  `CREATE INDEX IF NOT EXISTS aliases_user_id ON aliases(user_id)`,
];

type QueryMeta = { changes: number };
type QueryResult<T = Record<string, unknown>> = { results: T[]; meta: QueryMeta };

interface DbAdapter {
  get<T>(sql: string, params: SqlValue[]): Promise<T | null>;
  all<T>(sql: string, params: SqlValue[]): Promise<T[]>;
  run(sql: string, params: SqlValue[]): Promise<QueryResult>;
  batch(statements: SqlStatement[]): Promise<QueryResult[]>;
}

const initializedD1 = new WeakMap<D1Database, Promise<void>>();

export async function getCloudflareEnv(): Promise<Partial<CloudflareEnv>> {
  try {
    const context = await getCloudflareContext({ async: true });
    return (context?.env ?? {}) as Partial<CloudflareEnv>;
  } catch {
    return {};
  }
}

async function ensureD1Schema(database: D1Database): Promise<void> {
  let pending = initializedD1.get(database);
  if (!pending) {
    pending = (async () => {
      await database.batch(SCHEMA_STATEMENTS.map((sql) => database.prepare(sql)));
    })().catch((error) => {
      initializedD1.delete(database);
      throw error;
    });
    initializedD1.set(database, pending);
  }
  await pending;
}

function wrapD1(database: D1Database): DbAdapter {
  return {
    async get<T>(sql: string, params: SqlValue[]) {
      const row = await database.prepare(sql).bind(...params).first<T>();
      return row ?? null;
    },
    async all<T>(sql: string, params: SqlValue[]) {
      const result = await database.prepare(sql).bind(...params).all<T>();
      return result.results ?? [];
    },
    async run(sql: string, params: SqlValue[]) {
      const result = (await database.prepare(sql).bind(...params).run()) as D1Result;
      return {
        results: (result.results ?? []) as Record<string, unknown>[],
        meta: { changes: result.meta?.changes ?? 0 },
      };
    },
    async batch(statements: SqlStatement[]) {
      if (!statements.length) return [];
      const results = await database.batch(
        statements.map((statement) =>
          statement.params?.length
            ? database.prepare(statement.sql).bind(...statement.params)
            : database.prepare(statement.sql),
        ),
      );
      return results.map((result) => ({
        results: (result.results ?? []) as Record<string, unknown>[],
        meta: { changes: result.meta?.changes ?? 0 },
      }));
    },
  };
}

type NodeSqliteStatement = {
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
  run: (...params: unknown[]) => { changes?: number | bigint };
};

type NodeSqliteDb = {
  exec: (sql: string) => void;
  prepare: (sql: string) => NodeSqliteStatement;
};

async function getLocalDevAdapter(): Promise<DbAdapter> {
  const globalForDev = globalThis as typeof globalThis & { __ishtikLocalDevDb?: NodeSqliteDb };
  if (!globalForDev.__ishtikLocalDevDb) {
    // Loaded dynamically only in non-production Node.js when no Cloudflare D1 binding is attached.
    const runtimeImport = (specifier: string) => import(/* webpackIgnore: true */ specifier);
    const sqliteSpec = "node:" + "sqlite";
    const fsSpec = "node:" + "fs";
    const pathSpec = "node:" + "path";
    const [{ DatabaseSync }, { mkdirSync }, { dirname, resolve }] = await Promise.all([
      runtimeImport(sqliteSpec) as Promise<{ DatabaseSync: new (file: string) => NodeSqliteDb }>,
      runtimeImport(fsSpec) as Promise<{ mkdirSync: (p: string, o?: { recursive?: boolean }) => void }>,
      runtimeImport(pathSpec) as Promise<{ dirname: (p: string) => string; resolve: (p: string) => string }>,
    ]);
    const file = resolve(process.env.DATABASE_PATH?.trim() || "./data/ishtik.sqlite");
    mkdirSync(dirname(file), { recursive: true });
    const sqlite = new DatabaseSync(file);
    sqlite.exec("PRAGMA busy_timeout = 30000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    for (const statement of SCHEMA_STATEMENTS) {
      sqlite.exec(statement);
    }
    globalForDev.__ishtikLocalDevDb = sqlite;
  }

  const sqlite = globalForDev.__ishtikLocalDevDb;
  return {
    async get<T>(sql: string, params: SqlValue[]) {
      return (sqlite.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async all<T>(sql: string, params: SqlValue[]) {
      return (sqlite.prepare(sql).all(...params) as T[]) ?? [];
    },
    async run(sql: string, params: SqlValue[]) {
      const result = sqlite.prepare(sql).run(...params);
      return { results: [], meta: { changes: Number(result.changes ?? 0) } };
    },
    async batch(statements: SqlStatement[]) {
      if (!statements.length) return [];
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results: QueryResult[] = [];
        for (const statement of statements) {
          const runResult = sqlite.prepare(statement.sql).run(...(statement.params ?? []));
          results.push({ results: [], meta: { changes: Number(runResult.changes ?? 0) } });
        }
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        try { sqlite.exec("ROLLBACK"); } catch { }
        throw error;
      }
    },
  };
}

async function getAdapter(): Promise<DbAdapter> {
  const cfEnv = await getCloudflareEnv();
  if (cfEnv.DB) {
    await ensureD1Schema(cfEnv.DB);
    return wrapD1(cfEnv.DB);
  }
  if (process.env.NODE_ENV !== "production") {
    return getLocalDevAdapter();
  }
  throw new HttpError(
    500,
    "Cloudflare D1 binding (DB) is not configured. Check wrangler.jsonc and run migrations.",
    "configuration_error",
  );
}

export async function dbGet<T>(sql: string, ...params: SqlValue[]): Promise<T | null> {
  return (await getAdapter()).get<T>(sql, params);
}

export async function dbAll<T>(sql: string, ...params: SqlValue[]): Promise<T[]> {
  return (await getAdapter()).all<T>(sql, params);
}

export async function dbRun(sql: string, ...params: SqlValue[]): Promise<QueryResult> {
  return (await getAdapter()).run(sql, params);
}

export async function dbBatch(statements: SqlStatement[]): Promise<QueryResult[]> {
  return (await getAdapter()).batch(statements);
}
