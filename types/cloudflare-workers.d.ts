/**
 * Minimal ambient types for the Cloudflare Workers runtime (t5, round 3).
 *
 * "cloudflare:workers" is a runtime-provided virtual module with no TS
 * declarations, and D1Database / R2Bucket / Fetcher are runtime globals.
 * This file declares the exact structural subset this repo uses (grep of
 * env.* / db.prepare usage in app/api, db, lib, worker) instead of installing
 * @cloudflare/workers-types. Type-only: zero runtime behavior change.
 *
 * Shapes are compatible with:
 *  - lib/portfolio.ts SqlDatabase / PreparedStatement (all<T> / first<T> / bind)
 *  - drizzle-orm/d1 (global D1Database / D1PreparedStatement / D1Result / D1Response)
 *  - vinext WorkerAssetEnv (ASSETS.fetch(Request))
 */

/** Result metadata shared by D1 run/all responses (fields unused by repo code). */
interface D1Response {
  success: boolean;
  meta: Record<string, unknown>;
}

interface D1Result<T = Record<string, unknown>> extends D1Response {
  results: T[];
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<D1Response>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(): Promise<T[]>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

/** put() is used by app/api/ocr/route.ts; get(key).text() is the read-only market snapshot path. */
interface R2Object {
  key: string;
  size: number;
  text(): Promise<string>;
}

interface R2Bucket {
  get(key: string): Promise<R2Object | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob | null,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<R2Object | null>;
}

/** Service/asset binding used by worker/index.ts (env.ASSETS.fetch). */
interface Fetcher {
  fetch(input: RequestInfo | Request, init?: RequestInit): Promise<Response>;
}

declare module "cloudflare:workers" {
  /** Bindings per .openai/hosting.json: d1=DB, r2=BUCKET; ASSETS injected by the platform. */
  export const env: {
    DB: D1Database;
    BUCKET: R2Bucket;
    ASSETS?: Fetcher;
  };
}