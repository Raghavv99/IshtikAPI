import type { D1Database, Fetcher } from "@cloudflare/workers-types";

declare global {
  interface CloudflareEnv {
    DB: D1Database;
    ASSETS: Fetcher;
    ENCRYPTION_KEY?: string;
    APP_URL?: string;
    DATABASE_PATH?: string;
  }
}

export {};
