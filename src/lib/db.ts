import "server-only";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env } from "@/lib/env";

const file = resolve(env.DATABASE_PATH);
mkdirSync(dirname(file), { recursive: true });

const globalForDb = globalThis as typeof globalThis & { ishtikDb?: DatabaseSync };
export const db = globalForDb.ishtikDb ?? new DatabaseSync(file);
globalForDb.ishtikDb = db;
db.exec("PRAGMA busy_timeout = 30000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");

db.exec("BEGIN IMMEDIATE");
try {
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, kind TEXT NOT NULL, base_url TEXT, encrypted_key TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS aliases (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    target_model TEXT NOT NULL, fallback_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
    fallback_model TEXT, enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, name)
  );
  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active', rate_limit INTEGER, spend_limit REAL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_used_at TEXT
  );
  CREATE TABLE IF NOT EXISTS key_model_aliases (
    api_key_id TEXT PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
    alias_id TEXT NOT NULL REFERENCES aliases(id) ON DELETE CASCADE,
    model_name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rate_windows (
    api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
    window_start TEXT NOT NULL, request_count INTEGER NOT NULL,
    PRIMARY KEY(api_key_id, window_start)
  );
  CREATE TABLE IF NOT EXISTS usage_logs (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL, alias TEXT NOT NULL,
    target_model TEXT NOT NULL, provider TEXT NOT NULL, status INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost REAL NOT NULL DEFAULT 0, latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS usage_user_created ON usage_logs(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS usage_key_created ON usage_logs(api_key_id, created_at DESC);
`);

  const usageColumns = db.prepare("PRAGMA table_info(usage_logs)").all() as { name: string }[];
  if (!usageColumns.some((column) => column.name === "estimated_cost")) {
    db.exec("ALTER TABLE usage_logs ADD COLUMN estimated_cost REAL NOT NULL DEFAULT 0");
  }
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}
